import {
  BookingNoticeDeliveryStatus,
  BookingNoticeKind,
  BookingNoticeRecipientRole,
  BookingNoticeStatus,
  MembershipStatus,
  Prisma,
} from '@prisma/client';
import {
  SYSTEM_KEY_OWNER,
  SYSTEM_KEY_STAFF,
} from '../../common/authz/permissions';
import {
  bookingNoticePushMessage,
  type BookingPushBooking,
} from './booking-push-payload';
import {
  retryDelayMs,
  type NotificationOutboxService,
  type OutboxClient,
} from './notification-outbox.service';

/**
 * Persistencia de los avisos internos de reserva.
 *
 * Vive fuera de `BookingNoticesService` porque el mismo hecho se escribe desde
 * tres sitios que deben compartir las reglas: el alta (después del commit), la
 * cancelación/denegación (dentro de la transacción del estado) y el consumidor
 * de reintentos. Toda la escritura es idempotente por `(bookingId, kind)` y por
 * `(noticeId, recipientUserId)`, y las filas del outbox por `dedupeKey`, de modo
 * que repetir una entrega nunca duplica el aviso, sus entregas ni su push.
 */

/** Intentos antes de dejar un aviso `failed` en estado terminal. */
export const MAX_NOTICE_ATTEMPTS = 5;

/** Primer reintento de un aviso que no pudo entregarse. */
export const NOTICE_RETRY_DELAY_MS = 5 * 60_000;

/** Motivo persistido cuando la sede no tiene destinatarios internos. */
export const NOTICE_NO_RECIPIENTS = 'NO_RECIPIENTS';

/**
 * Cliente mínimo para escribir un aviso: vale tanto el `PrismaService` como la
 * `tx` de una transacción interactiva, que es lo que permite guardar el aviso
 * junto al cambio de estado.
 */
export type NoticeClient = Pick<
  Prisma.TransactionClient,
  | 'booking'
  | 'membership'
  | 'bookingNotice'
  | 'bookingNoticeDelivery'
> &
  OutboxClient;

export interface NoticeRecipient {
  userId: string;
  role: BookingNoticeRecipientRole;
}

export interface NoticeBooking extends BookingPushBooking {
  establishmentId: string;
  establishment: {
    name: string;
    notifyOwnerOnBooking: boolean;
    timezone: string;
  };
}

export const noticeBookingSelect = {
  id: true,
  publicCode: true,
  establishmentId: true,
  spaceId: true,
  playerId: true,
  startsAt: true,
  endsAt: true,
  totalMinor: true,
  currency: true,
  paymentMethod: true,
  space: { select: { name: true } },
  player: { select: { profile: { select: { displayName: true } } } },
  establishment: {
    select: {
      name: true,
      notifyOwnerOnBooking: true,
      timezone: true,
    },
  },
} satisfies Prisma.BookingSelect;

export async function loadNoticeBooking(
  client: NoticeClient,
  bookingId: string,
): Promise<NoticeBooking | null> {
  return client.booking.findUnique({
    where: { id: bookingId },
    select: noticeBookingSelect,
  });
}

/**
 * Miembros activos de la sede con rol interno. El jugador que reservó nunca es
 * destinatario, aunque también tenga un rol en la sede; el Dueño solo recibe
 * cuando la sede lo pidió. Los grupos de otra sede no cuentan.
 */
export async function resolveNoticeRecipients(
  client: NoticeClient,
  establishmentId: string,
  playerId: string,
  notifyOwner: boolean,
): Promise<NoticeRecipient[]> {
  const memberships = await client.membership.findMany({
    where: {
      establishmentId,
      status: MembershipStatus.active,
      groups: {
        some: {
          group: {
            establishmentId,
            systemKey: { in: [SYSTEM_KEY_STAFF, SYSTEM_KEY_OWNER] },
          },
        },
      },
    },
    select: {
      userId: true,
      groups: { select: { group: { select: { systemKey: true } } } },
    },
    orderBy: { userId: 'asc' },
  });

  const recipients = new Map<string, BookingNoticeRecipientRole>();

  for (const membership of memberships) {
    if (membership.userId === playerId) continue;

    const keys = new Set(
      membership.groups.map((assignment) => assignment.group.systemKey),
    );

    if (keys.has(SYSTEM_KEY_STAFF)) {
      recipients.set(membership.userId, BookingNoticeRecipientRole.staff);
      continue;
    }

    if (keys.has(SYSTEM_KEY_OWNER) && notifyOwner) {
      recipients.set(membership.userId, BookingNoticeRecipientRole.owner);
    }
  }

  return [...recipients.entries()]
    .map(([userId, role]) => ({ userId, role }))
    .sort((left, right) => {
      if (left.role !== right.role) {
        return left.role === BookingNoticeRecipientRole.staff ? -1 : 1;
      }
      return left.userId.localeCompare(right.userId);
    });
}

/**
 * Crea el aviso si falta. `created` distingue el aviso nuevo del que ya existía:
 * solo quien lo insertó (o quien recupera una fila `failed`) escribe entregas y
 * push, y esa es la razón por la que un reenvío dentro de una transacción no
 * puede chocar contra una clave única ya usada.
 */
export async function insertNoticeRow(
  client: NoticeClient,
  booking: NoticeBooking,
  kind: BookingNoticeKind,
): Promise<{ id: string; created: boolean; status: BookingNoticeStatus }> {
  const inserted = await client.bookingNotice.createMany({
    data: [
      {
        ...noticeContent(booking, kind),
        status: BookingNoticeStatus.delivered,
        attempts: 1,
      },
    ],
    skipDuplicates: true,
  });

  const row = await client.bookingNotice.findUniqueOrThrow({
    where: { bookingId_kind: { bookingId: booking.id, kind } },
    select: { id: true, status: true },
  });

  return { id: row.id, created: inserted.count > 0, status: row.status };
}

/**
 * Reclamo atómico de una fila `failed` (o `pending` de un intento previo): solo
 * el proceso que consigue mover el estado escribe el fan-out, así que dos
 * consumidores concurrentes no duplican entregas ni pushes.
 */
export async function claimNoticeForDelivery(
  client: NoticeClient,
  noticeId: string,
): Promise<boolean> {
  const claimed = await client.bookingNotice.updateMany({
    where: { id: noticeId, status: BookingNoticeStatus.failed },
    data: {
      status: BookingNoticeStatus.delivered,
      attempts: { increment: 1 },
      failureReason: null,
      nextAttemptAt: null,
    },
  });

  return claimed.count > 0;
}

/** Entregas por destinatario y push congelado en el outbox. */
export async function writeNoticeFanout(
  client: NoticeClient,
  outbox: NotificationOutboxService,
  booking: NoticeBooking,
  kind: BookingNoticeKind,
  noticeId: string,
  recipients: readonly NoticeRecipient[],
): Promise<void> {
  await client.bookingNoticeDelivery.createMany({
    data: recipients.map((recipient) => ({
      noticeId,
      establishmentId: booking.establishmentId,
      recipientUserId: recipient.userId,
      recipientRole: recipient.role,
      status: BookingNoticeDeliveryStatus.delivered,
      attempts: 1,
    })),
    skipDuplicates: true,
  });

  const message = bookingNoticePushMessage(booking, kind);
  for (const recipient of recipients) {
    await outbox.enqueue(client, {
      establishmentId: booking.establishmentId,
      kind: 'booking_notice',
      dedupeKey: `booking_notice:${booking.id}:${kind}:${recipient.userId}`,
      recipientUserId: recipient.userId,
      message,
    });
  }
}

/**
 * Aviso entregado: inserta la fila y, cuando es nueva o estaba `failed`, sus
 * entregas y su push. Un aviso ya entregado no se reescribe ni se reencola.
 */
export async function deliverNotice(
  client: NoticeClient,
  outbox: NotificationOutboxService,
  booking: NoticeBooking,
  kind: BookingNoticeKind,
  recipients: readonly NoticeRecipient[],
): Promise<string> {
  const notice = await insertNoticeRow(client, booking, kind);
  const recovering = notice.status === BookingNoticeStatus.failed;

  if (!notice.created && !recovering) return notice.id;
  if (recovering) await claimNoticeForDelivery(client, notice.id);

  await writeNoticeFanout(client, outbox, booking, kind, notice.id, recipients);

  return notice.id;
}

/**
 * Aviso `failed` con su próximo intento agendado. La clave `(bookingId, kind)`
 * es única, así que se actualiza la fila existente en lugar de crear otra: el
 * reintento respeta `nextAttemptAt` en vez de repetir el envío en cada pasada.
 */
export async function persistFailedNotice(
  client: NoticeClient,
  booking: NoticeBooking,
  kind: BookingNoticeKind,
  reason: string,
  now: Date,
): Promise<void> {
  const nextAttemptAt = new Date(now.getTime() + NOTICE_RETRY_DELAY_MS);

  const inserted = await client.bookingNotice.createMany({
    data: [
      {
        ...noticeContent(booking, kind),
        status: BookingNoticeStatus.failed,
        attempts: 1,
        failureReason: reason,
        nextAttemptAt,
      },
    ],
    skipDuplicates: true,
  });

  if (inserted.count > 0) return;

  // Un aviso ya entregado no se degrada: solo se reprograma el que sigue
  // pendiente de entrega.
  await client.bookingNotice.updateMany({
    where: {
      bookingId: booking.id,
      kind,
      status: BookingNoticeStatus.failed,
    },
    data: { attempts: { increment: 1 }, failureReason: reason, nextAttemptAt },
  });
}

/**
 * Deja el aviso terminal: conserva el motivo pero sin `nextAttemptAt`, así el
 * consumidor no vuelve a recogerlo. Se usa cuando el aviso ya no puede
 * entregarse nunca (la reserva desapareció).
 */
export async function markNoticeTerminal(
  client: NoticeClient,
  notice: { id: string },
  reason: string,
): Promise<void> {
  await client.bookingNotice.updateMany({
    where: { id: notice.id, status: BookingNoticeStatus.failed },
    data: { attempts: { increment: 1 }, failureReason: reason, nextAttemptAt: null },
  });
}

/**
 * Registra otro fallo del consumidor de reintentos con backoff acotado.
 * Devuelve `true` cuando se agotaron los intentos: la fila queda `failed` sin
 * `nextAttemptAt`, es decir, terminal y fuera de la consulta del consumidor.
 */
export async function recordNoticeRetryFailure(
  client: NoticeClient,
  notice: { id: string; attempts: number },
  reason: string,
  now: Date,
): Promise<boolean> {
  const attempts = notice.attempts + 1;
  const exhausted = attempts >= MAX_NOTICE_ATTEMPTS;

  await client.bookingNotice.updateMany({
    where: { id: notice.id, status: BookingNoticeStatus.failed },
    data: {
      attempts,
      failureReason: reason,
      nextAttemptAt: exhausted
        ? null
        : new Date(now.getTime() + retryDelayMs(attempts)),
    },
  });

  return exhausted;
}

function noticeContent(
  booking: NoticeBooking,
  kind: BookingNoticeKind,
): Prisma.BookingNoticeUncheckedCreateInput {
  return {
    establishmentId: booking.establishmentId,
    bookingId: booking.id,
    kind,
    spaceId: booking.spaceId,
    playerId: booking.playerId,
    startsAt: booking.startsAt,
    endsAt: booking.endsAt,
    totalMinor: booking.totalMinor,
    currency: booking.currency,
    paymentMethod: booking.paymentMethod,
  };
}
