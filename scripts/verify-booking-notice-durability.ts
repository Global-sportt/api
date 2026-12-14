/**
 * Verificación contra PostgreSQL real de la durabilidad de los avisos internos
 * de reserva.
 *
 * Comprueba tres invariantes que un mock no puede probar:
 *
 *  1. El aviso de la cancelación y el estado `cancelled` comparten transacción:
 *     si el proceso muere después del `UPDATE`, no queda ni estado sin aviso ni
 *     aviso sin estado (rollback completo).
 *  2. Un fan-out que falla deja el aviso `failed` con `nextAttemptAt`, el
 *     consumidor no lo recoge antes de tiempo y, cuando lo recupera, escribe
 *     entregas y push en una sola transacción sin duplicar lo ya entregado.
 *  3. El total de una reserva de varias franjas se valida contra BIGINT antes
 *     del INSERT: PostgreSQL rechazaría el valor con 22003 (error interno).
 *
 * Uso (base efímera, nunca la de producción):
 *
 *   DATABASE_URL='postgresql://…/reservas_test?schema=public' \
 *     npx ts-node scripts/verify-booking-notice-durability.ts
 */
import { randomUUID } from 'node:crypto';
import {
  BookingNoticeKind,
  BookingNoticeStatus,
  BookingStatus,
  EstablishmentStatus,
  GroupScope,
  MembershipStatus,
  PaymentMethod,
  PrismaClient,
  SpaceStatus,
} from '@prisma/client';
import type { AppLogger } from '../src/common/logging/app-logger.service';
import { AppError } from '../src/common/errors/app-error';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  assertBookableTotal,
  BOOKING_TOTAL_MAX_MINOR,
} from '../src/modules/bookings/booking-slot';
import { BookingNoticesService } from '../src/modules/bookings/booking-notices.service';
import { BookingNoticeRetryService } from '../src/modules/bookings/booking-notice-retry.service';
import { applyStatusTransition } from '../src/modules/bookings/booking-status-transaction';
import {
  LoggingPushTransport,
  NotificationOutboxService,
} from '../src/modules/bookings/notification-outbox.service';

const prisma = new PrismaClient();

let failures = 0;

function check(name: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    console.log(`[OK]   ${name}`);
    return;
  }
  failures += 1;
  console.log(`[FAIL] ${name}`, detail === undefined ? '' : detail);
}

function assertTestDatabase(url: string | undefined): void {
  if (!url) throw new Error('DATABASE_URL es obligatoria');
  if (!/reservas_test/.test(url)) {
    throw new Error('DATABASE_URL debe apuntar a reservas_test');
  }
}

const logger = {
  raw: { info: () => undefined, error: () => undefined },
  error: () => undefined,
} as unknown as AppLogger;

interface Fixture {
  establishmentId: string;
  spaceId: string;
  playerId: string;
  staffId: string;
}

async function seedFixture(): Promise<Fixture> {
  const suffix = randomUUID().slice(0, 8);
  const establishment = await prisma.establishment.create({
    data: {
      name: `Sede avisos ${suffix}`,
      slug: `sede-avisos-${suffix}`,
      timezone: 'America/Bogota',
      currency: 'COP',
      status: EstablishmentStatus.active,
    },
    select: { id: true },
  });

  const space = await prisma.space.create({
    data: {
      establishmentId: establishment.id,
      name: 'Cancha 1',
      slug: 'cancha-1',
      slotMinutes: 60,
      basePriceMinor: 30_000n,
      status: SpaceStatus.active,
    },
    select: { id: true },
  });

  const [player, staff] = await Promise.all([
    prisma.user.create({
      data: { email: `player-${suffix}@example.test` },
      select: { id: true },
    }),
    prisma.user.create({
      data: { email: `staff-${suffix}@example.test` },
      select: { id: true },
    }),
  ]);

  const group = await prisma.securityGroup.create({
    data: {
      establishmentId: establishment.id,
      slug: 'administrador',
      name: 'Administrador',
      scope: GroupScope.establishment,
      isSystem: true,
      systemKey: 'establishment:staff',
    },
    select: { id: true },
  });

  const membership = await prisma.membership.create({
    data: {
      userId: staff.id,
      establishmentId: establishment.id,
      status: MembershipStatus.active,
    },
    select: { id: true },
  });

  await prisma.membershipGroup.create({
    data: {
      membershipId: membership.id,
      groupId: group.id,
      establishmentId: establishment.id,
    },
  });

  // Dispositivo activo: el push del aviso se encola como `pending`.
  await prisma.notificationDevice.create({
    data: {
      userId: staff.id,
      token: `token-${suffix}`,
      platform: 'android',
      lastSeenAt: new Date(),
    },
  });

  return {
    establishmentId: establishment.id,
    spaceId: space.id,
    playerId: player.id,
    staffId: staff.id,
  };
}

async function createBooking(
  fixture: Fixture,
  startsAt: Date,
  totalMinor = 30_000n,
): Promise<string> {
  const booking = await prisma.booking.create({
    data: {
      publicCode: `BK${randomUUID().replace(/-/g, '').slice(0, 20).toUpperCase()}`,
      establishmentId: fixture.establishmentId,
      spaceId: fixture.spaceId,
      playerId: fixture.playerId,
      createdByUserId: fixture.playerId,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 60 * 60_000),
      status: BookingStatus.confirmed,
      paymentMethod: PaymentMethod.cash,
      totalMinor,
      currency: 'COP',
    },
    select: { id: true },
  });

  return booking.id;
}

function noticesWith(service: NotificationOutboxService): BookingNoticesService {
  return new BookingNoticesService(
    prisma as unknown as PrismaService,
    logger,
    service,
  );
}

async function main(): Promise<void> {
  assertTestDatabase(process.env.DATABASE_URL);

  const fixture = await seedFixture();
  const outbox = new NotificationOutboxService(
    prisma as unknown as PrismaService,
    logger,
    new LoggingPushTransport(logger),
  );
  const notices = noticesWith(outbox);
  const retry = new BookingNoticeRetryService(
    prisma as unknown as PrismaService,
    logger,
    outbox,
  );

  const base = Date.now() + 24 * 60 * 60_000;

  // 1. Estado y aviso comparten commit.
  const cancelId = await createBooking(fixture, new Date(base));
  await prisma.$transaction((tx) =>
    applyStatusTransition(tx, {
      bookingId: cancelId,
      where: {
        id: cancelId,
        playerId: fixture.playerId,
        status: {
          in: [BookingStatus.pending_payment, BookingStatus.confirmed],
        },
      },
      status: BookingStatus.cancelled,
      conflictMessage: 'estado cambiado',
      notices,
    }),
  );

  const cancelled = await prisma.booking.findUniqueOrThrow({
    where: { id: cancelId },
    select: { status: true },
  });
  const cancelledNotice = await prisma.bookingNotice.findUnique({
    where: { bookingId_kind: { bookingId: cancelId, kind: BookingNoticeKind.cancelled } },
    select: {
      id: true,
      status: true,
      deliveries: { select: { recipientUserId: true, status: true } },
    },
  });

  check('la reserva queda `cancelled`', cancelled.status === BookingStatus.cancelled);
  check(
    'el aviso `cancelled` queda entregado en la misma transacción',
    cancelledNotice?.status === BookingNoticeStatus.delivered,
    cancelledNotice,
  );
  check(
    'el aviso tiene entrega para el Administrador',
    cancelledNotice?.deliveries.some(
      (delivery) =>
        delivery.recipientUserId === fixture.staffId &&
        delivery.status === 'delivered',
    ) === true,
    cancelledNotice?.deliveries,
  );

  const push = await prisma.notificationPush.findUnique({
    where: {
      dedupeKey: `booking_notice:${cancelId}:cancelled:${fixture.staffId}`,
    },
    select: { status: true },
  });
  check('el push del aviso queda encolado', push?.status === 'pending', push);

  // 2. Un fallo posterior revierte estado y aviso juntos.
  const crashId = await createBooking(fixture, new Date(base + 2 * 60 * 60_000));
  await prisma
    .$transaction(async (tx) => {
      await applyStatusTransition(tx, {
        bookingId: crashId,
        where: {
          id: crashId,
          playerId: fixture.playerId,
          status: {
            in: [BookingStatus.pending_payment, BookingStatus.confirmed],
          },
        },
        status: BookingStatus.cancelled,
        conflictMessage: 'estado cambiado',
        notices,
      });
      throw new Error('parada simulada del proceso');
    })
    .catch(() => undefined);

  const afterCrash = await prisma.booking.findUniqueOrThrow({
    where: { id: crashId },
    select: { status: true },
  });
  const crashNotice = await prisma.bookingNotice.findUnique({
    where: { bookingId_kind: { bookingId: crashId, kind: BookingNoticeKind.cancelled } },
    select: { id: true },
  });
  check(
    'tras la parada la reserva sigue `confirmed` (rollback completo)',
    afterCrash.status === BookingStatus.confirmed,
    afterCrash,
  );
  check('no queda aviso huérfano de la cancelación revertida', crashNotice === null);

  // 3. Fan-out fallido → `failed` con nextAttemptAt → consumidor real.
  const failId = await createBooking(fixture, new Date(base + 4 * 60 * 60_000));
  const brokenNotices = new BookingNoticesService(
    prisma as unknown as PrismaService,
    logger,
    {
      enqueue: () => Promise.reject(new Error('transporte caído')),
    } as unknown as NotificationOutboxService,
  );

  await brokenNotices.createForBooking(failId, BookingNoticeKind.cancelled);

  const failed = await prisma.bookingNotice.findUniqueOrThrow({
    where: { bookingId_kind: { bookingId: failId, kind: BookingNoticeKind.cancelled } },
    select: {
      id: true,
      status: true,
      attempts: true,
      failureReason: true,
      nextAttemptAt: true,
    },
  });
  const hasSchedule =
    failed.status === BookingNoticeStatus.failed &&
    failed.nextAttemptAt !== null &&
    failed.nextAttemptAt.getTime() > Date.now();

  check(
    'un fan-out fallido deja el aviso `failed` con próximo intento futuro',
    hasSchedule,
    failed,
  );

  const before = await retry.retryDue(new Date());
  check(
    'el consumidor no recoge el aviso antes de `nextAttemptAt`',
    before.recovered === 0 && before.retried === 0 && before.failed === 0,
    before,
  );

  const dueAt = new Date(failed.nextAttemptAt!.getTime() + 1_000);
  const first = await retry.retryDue(dueAt);
  const recovered = await prisma.bookingNotice.findUniqueOrThrow({
    where: { id: failed.id },
    select: { status: true, attempts: true, nextAttemptAt: true, failureReason: true },
  });
  const deliveries = await prisma.bookingNoticeDelivery.count({
    where: { noticeId: failed.id },
  });
  const pushes = await prisma.notificationPush.count({
    where: { dedupeKey: `booking_notice:${failId}:cancelled:${fixture.staffId}` },
  });

  check('el consumidor recupera el aviso vencido', first.recovered === 1, first);
  check(
    'el aviso recuperado queda `delivered` y sin próximo intento',
    recovered.status === BookingNoticeStatus.delivered &&
      recovered.nextAttemptAt === null &&
      recovered.failureReason === null,
    recovered,
  );
  check('la recuperación escribe una entrega por destinatario', deliveries === 1, deliveries);
  check('la recuperación escribe exactamente un push', pushes === 1, pushes);

  const second = await retry.retryDue(dueAt);
  const deliveriesAfter = await prisma.bookingNoticeDelivery.count({
    where: { noticeId: failed.id },
  });
  const pushesAfter = await prisma.notificationPush.count({
    where: { dedupeKey: `booking_notice:${failId}:cancelled:${fixture.staffId}` },
  });

  check(
    'una segunda pasada no duplica entregas ni push',
    second.recovered === 0 &&
      second.skipped === 0 &&
      deliveriesAfter === deliveries &&
      pushesAfter === pushes,
    { second, deliveriesAfter, pushesAfter },
  );

  // 4. El total fuera de BIGINT lo rechaza PostgreSQL y la API lo valida antes.
  const overflowId = await createBooking(fixture, new Date(base + 6 * 60 * 60_000));
  let sqlRejected = false;
  try {
    await prisma.$executeRaw`UPDATE "bookings" SET "total_minor" = 9223372036854775808 WHERE "id" = ${overflowId}::uuid`;
  } catch {
    sqlRejected = true;
  }
  check(
    'PostgreSQL rechaza un total mayor que BIGINT (22003)',
    sqlRejected,
  );

  let validated = false;
  try {
    assertBookableTotal((BOOKING_TOTAL_MAX_MINOR + 1n).toString());
  } catch (error) {
    validated =
      error instanceof AppError &&
      error.getStatus() === 400 &&
      error.code === 'VALIDATION_ERROR';
  }
  check(
    'la validación previa responde 400 en lugar de llegar al INSERT',
    validated,
  );
  check(
    'el máximo exacto de BIGINT sigue siendo válido',
    (() => {
      try {
        assertBookableTotal(BOOKING_TOTAL_MAX_MINOR.toString());
        return true;
      } catch {
        return false;
      }
    })(),
  );

  console.log(
    failures === 0
      ? '\n[verify-booking-notice-durability] OK, sin fallos.'
      : `\n[verify-booking-notice-durability] ${failures} fallo(s).`,
  );
  process.exitCode = failures === 0 ? 0 : 1;
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
