import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  BookingNoticeKind,
  BookingStatus,
  EstablishmentStatus,
  PaymentMethod,
  Prisma,
  SpaceStatus,
  UserStatus,
} from '@prisma/client';
import { queryPlanToPrisma } from '@cerbos/orm-prisma';
import {
  AUTHORIZATION_SERVICE,
  AUTHZ_PERMISSION_RESOLVER,
  type AuthorizationService,
  type PermissionResolver,
} from '@/common/authz/authorization.types';
import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import {
  getZonedDateTimeParts,
  isValidDateOnly,
  wallClockToUtc,
} from '@/common/time/zoned-time';
import { PrismaService } from '@/prisma/prisma.service';
import { AppConfigService } from '@/config/app-config.service';
import type {
  GeneratedSlot,
  SlotScheduleException,
} from '@/modules/spaces/slot-generator.types';
import { SlotsService } from '@/modules/spaces/slots.service';
import {
  computeBookingRequestHash,
  normalizeIdempotencyKey,
} from './booking-idempotency';
import { BookingNotificationsService } from './booking-notifications.service';
import { BookingNoticesService } from './booking-notices.service';
import { BookingRemindersService } from './booking-reminders.service';
import { assertBookingTransition } from './booking-state';
import { establishmentNotFound, spaceNotFound } from './booking-errors';
import {
  findRequestedRange,
} from './booking-slot';
import type { BookingWithPlayerContactResponseDto } from './dto/booking-with-player-contact-response.dto';
import type { CreateBookingDto } from './dto/create-booking.dto';
import type { CreateTenantBookingDto } from './dto/create-tenant-booking.dto';
import {
  findBookingListPage,
  mapBookingListPage,
} from './booking-list-page.query';
import {
  emptyBookingListPage,
  type PaginatedBookingList,
} from './bookings-pagination';
import type { ListBookingsQueryDto } from './dto/list-bookings-query.dto';
import type { PaymentLinkEmailResponseDto } from './dto/payment-link-email-response.dto';
import type { PaymentReminderResponseDto } from './dto/payment-reminder-response.dto';
import type { SendPaymentReminderDto } from './dto/send-payment-reminder.dto';
import {
  formatBookingAmount,
  formatBookingDateTime,
} from './booking-notifications.service';
import {
  PAYMENT_REMINDER_MESSAGE_MAX_LEN,
  renderPaymentReminderMessage,
} from './payment-reminder-message';
import {
  PAYMENT_LINK_EMAIL_COOLDOWN_MS,
  PAYMENT_REMINDER_COOLDOWN_MS,
} from './booking.constants';
import {
  claimPaymentLinkEmailCooldown,
  revertBookingTimestampClaim,
} from './payment-channel.helpers';
import { assertDayOpenForInstant } from './day-close.service';
import { DiscountCodesService } from '@/modules/discounts/discount-codes.service';
import { normalizeDiscountCode } from '@/modules/discounts/discount-code';
import { logBookingAudit } from './booking-audit';
import { BookingInsertService } from './booking-insert.service';
import {
  bookingSelect,
  toBookingResponse,
  type BookingRow,
} from './booking-row';
import type { ResolvedSlot } from './booking-creation.types';

/**
 * Transfer instructions need the frozen key snapshot. It is selected only by
 * the explicit `/transfer-instructions` read, never by the shared
 * `bookingSelect`, so listings and booking details cannot leak it.
 */
const transferBookingSelect = {
  ...bookingSelect,
  transferKeySnapshot: true,
} satisfies Prisma.BookingSelect;

/**
 * Agenda rows only need the fields the daily operation screen renders. The
 * space is included so each booking carries its own reference even though the
 * response also groups by space.
 */
const agendaBookingSelect = {
  id: true,
  publicCode: true,
  spaceId: true,
  startsAt: true,
  endsAt: true,
  status: true,
  totalMinor: true,
  currency: true,
  player: {
    select: {
      id: true,
      email: true,
      profile: { select: { displayName: true } },
    },
  },
  space: { select: { id: true, name: true, slug: true } },
} satisfies Prisma.BookingSelect;

type AgendaBookingRow = Prisma.BookingGetPayload<{
  select: typeof agendaBookingSelect;
}>;

const AGENDA_REVENUE_STATUSES: ReadonlySet<BookingStatus> = new Set([
  BookingStatus.confirmed,
  BookingStatus.checked_in,
  BookingStatus.completed,
  BookingStatus.no_show,
]);

type PlanResourcesResponseShape = Parameters<
  typeof queryPlanToPrisma
>[0]['queryPlan'];

/**
 * A booking may start a few seconds in the past only to absorb clock skew
 * between the client and the API. Anything older is rejected.
 */
export const BOOKING_START_TOLERANCE_MS = 30_000;

export interface BookingResponse {
  id: string;
  publicCode: string;
  establishmentId: string;
  spaceId: string;
  playerId: string;
  createdByUserId: string;
  startsAt: string;
  endsAt: string;
  status: BookingStatus;
  paymentMethod: PaymentMethod;
  totalMinor: string;
  discountCode: string | null;
  discountPercent: number | null;
  discountMinor: string;
  currency: string;
  expiresAt: string | null;
  lastPaymentReminderAt: string | null;
  lastPaymentLinkEmailAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BookingActionResult {
  booking: BookingResponse;
  /** True when the result is the current state of a previous request. */
  replay: boolean;
}

/**
 * Payment data shown only to the player who owns a pending transfer booking.
 * The key is the frozen snapshot, not the establishment's current key.
 */
export interface TransferInstructionsResponse {
  bookingId: string;
  publicCode: string;
  paymentMethod: PaymentMethod;
  status: BookingStatus;
  totalMinor: string;
  currency: string;
  expiresAt: string | null;
  transferKey: string;
}

export interface AgendaBooking {
  id: string;
  publicCode: string;
  startsAt: string;
  endsAt: string;
  status: BookingStatus;
  totalMinor: string;
  currency: string;
  player: {
    id: string;
    displayName: string | null;
    email: string;
  };
  space: {
    id: string;
    name: string;
    slug: string;
  };
}

export interface AgendaSpace {
  id: string;
  name: string;
  slug: string;
  bookings: AgendaBooking[];
}

export interface AgendaTotals {
  bookings: number;
  /**
   * Sum of `totalMinor` for confirmed, checked_in, completed and no_show.
   * Serialized as a string because the column is a `BigInt`.
   */
  revenueMinor: string;
  byStatus: Record<BookingStatus, number>;
}

export interface AgendaResponse {
  date: string;
  timezone: string;
  currency: string;
  spaces: AgendaSpace[];
  totals: AgendaTotals;
}

@Injectable()
export class BookingsService {
  /**
   * Autoridad de persistencia del alta. Se construye con las mismas
   * dependencias cuando el contenedor no la inyecta, para que la clase siga
   * siendo usable con el constructor posicional de los specs.
   */
  private readonly inserts: BookingInsertService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly slots: SlotsService,
    @Inject(AUTHZ_PERMISSION_RESOLVER)
    private readonly permissions: PermissionResolver,
    @Inject(AUTHORIZATION_SERVICE)
    private readonly authorization: AuthorizationService,
    private readonly logger: AppLogger,
    private readonly notifications: BookingNotificationsService,
    private readonly bookingNotices: BookingNoticesService,
    private readonly bookingReminders: BookingRemindersService,
    private readonly config: AppConfigService,
    private readonly discountCodes: DiscountCodesService,
    @Optional() insertService?: BookingInsertService,
  ) {
    this.inserts =
      insertService ??
      new BookingInsertService(prisma, config, discountCodes, logger);
  }

  /**
   * `POST /bookings`: a player books for themself. The controller always
   * passes the authenticated principal as actor; `playerId` is never read
   * from the body (Q16).
   */
  async createForPlayer(
    actorId: string,
    dto: CreateBookingDto,
    idempotencyHeader?: string | string[],
  ): Promise<BookingActionResult> {
    const times = normalizeRequestTimes(dto.startsAt, dto.endsAt);
    const idempotencyKey = normalizeIdempotencyKey(idempotencyHeader);

    const space = await this.findSpaceForOwnBooking(dto.spaceId);
    const requestHash = idempotencyKey
      ? computeBookingRequestHash({
          establishmentId: space.establishmentId,
          spaceId: dto.spaceId,
          playerId: actorId,
          startsAt: times.startsAtIso,
          endsAt: times.endsAtIso,
          paymentMethod: dto.paymentMethod,
          ...(dto.discountCode
            ? { discountCode: normalizeDiscountCode(dto.discountCode) }
            : {}),
        })
      : null;

    const replay = await this.inserts.replayOf(
      actorId,
      idempotencyKey,
      requestHash,
    );
    if (replay) return replay;

    // F-01: a fresh booking must start in the future. Replays above keep
    // their idempotent 200 even after the slot has started.
    assertStartsAtNotInPast(new Date(times.startsAtIso));

    const resolved = await this.resolveBookableSlot({
      spaceId: dto.spaceId,
      startsAtIso: times.startsAtIso,
      endsAtIso: times.endsAtIso,
    });

    await assertDayOpenForInstant(
      this.prisma,
      resolved.establishmentId,
      resolved.startsAt,
      resolved.timezone,
    );

    const result = await this.inserts.insert({
      actorId,
      playerId: actorId,
      paymentMethod: dto.paymentMethod,
      idempotencyKey,
      requestHash,
      resolved,
      discount: await this.resolveDiscount(
        resolved.establishmentId,
        dto.discountCode,
        resolved.totalMinor,
      ),
    });

    // Only a real insert triggers the email; idempotent replays stay silent.
    if (!result.replay) await this.announceCreation(result.booking.id);

    return result;
  }

  /**
   * `POST /establishments/:id/bookings`: staff/owner books on behalf of an
   * active player. The establishment comes exclusively from the path.
   */
  async createForTenant(
    actorId: string,
    establishmentId: string,
    dto: CreateTenantBookingDto,
    idempotencyHeader?: string | string[],
  ): Promise<BookingActionResult> {
    const times = normalizeRequestTimes(dto.startsAt, dto.endsAt);
    const idempotencyKey = normalizeIdempotencyKey(idempotencyHeader);

    const space = await this.findSpaceForTenantBooking(
      dto.spaceId,
      establishmentId,
    );
    const requestHash = idempotencyKey
      ? computeBookingRequestHash({
          establishmentId,
          spaceId: space.id,
          playerId: dto.playerId,
          startsAt: times.startsAtIso,
          endsAt: times.endsAtIso,
          paymentMethod: dto.paymentMethod,
          ...(dto.discountCode
            ? { discountCode: normalizeDiscountCode(dto.discountCode) }
            : {}),
        })
      : null;

    const replay = await this.inserts.replayOf(
      actorId,
      idempotencyKey,
      requestHash,
    );
    if (replay) return replay;

    // F-01: applies to tenant creation too; only real replays skip it.
    assertStartsAtNotInPast(new Date(times.startsAtIso));

    await this.assertActivePlayer(dto.playerId);

    const resolved = await this.resolveBookableSlot({
      spaceId: dto.spaceId,
      establishmentId,
      startsAtIso: times.startsAtIso,
      endsAtIso: times.endsAtIso,
    });

    await assertDayOpenForInstant(
      this.prisma,
      establishmentId,
      resolved.startsAt,
      resolved.timezone,
    );

    const result = await this.inserts.insert({
      actorId,
      playerId: dto.playerId,
      paymentMethod: dto.paymentMethod,
      idempotencyKey,
      requestHash,
      resolved,
      discount: await this.resolveDiscount(
        establishmentId,
        dto.discountCode,
        resolved.totalMinor,
      ),
    });

    // Only a real insert triggers the email; idempotent replays stay silent.
    if (!result.replay) await this.announceCreation(result.booking.id);

    return result;
  }

  /**
   * Efectos posteriores al commit de un alta real: correo al cliente, aviso
   * interno de la sede y recordatorios. Ninguno convierte una reserva ya
   * persistida en una respuesta de error. Se omite en los replays idempotentes.
   */
  private async announceCreation(bookingId: string): Promise<void> {
    void this.notifications.notifyCreated(bookingId);
    // El aviso interno nunca lanza; si falla queda registrado.
    await this.bookingNotices.createForBooking(bookingId);
    // Recordatorios del cliente (-3 h, -1 h, inicio). El servicio omite las
    // reservas que no están confirmadas y los horarios ya pasados.
    await this.scheduleReminders(bookingId);
  }

  /**
   * Own list: the Cerbos plan is always ANDed with `playerId = principal.id`,
   * even when the plan is ALWAYS_ALLOWED (platform-admin). This is the Q16
   * invariant; the filter is applied in SQL, not after loading rows.
   */
  async listMine(
    actorId: string,
    query: ListBookingsQueryDto,
  ): Promise<PaginatedBookingList<BookingResponse>> {
    const planFilter = await this.planFilter(actorId, null);
    if (planFilter === null) return emptyBookingListPage();

    const page = await findBookingListPage(this.prisma, {
      and: [planFilter, { playerId: actorId }],
      query,
      select: bookingSelect,
    });
    return mapBookingListPage(page, toBookingResponse);
  }

  /**
   * Own detail. The booking is loaded by id and actually evaluated by Cerbos
   * with the real resource attributes (F-06); a foreign booking is still 404
   * because `/me` keeps the `playerId = actor` invariant even for
   * platform-admin.
   */
  async getMine(actorId: string, bookingId: string): Promise<BookingResponse> {
    const row = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: bookingSelect,
    });

    if (!row) throw bookingNotFound();
    await this.assertCanAccessOwnBooking(actorId, row, 'read');

    return toBookingResponse(row);
  }

  /**
   * Transfer instructions for the player who owns the booking.
   *
   * Only the frozen snapshot is exposed: rotating the establishment key never
   * changes what an existing booking shows. A foreign booking is 404, and a
   * booking that is not a pending transfer payment is a clear 409 without the
   * key. The response is deliberately not reused by `/me/bookings` or the
   * tenant listing.
   */
  async getTransferInstructions(
    actorId: string,
    bookingId: string,
  ): Promise<TransferInstructionsResponse> {
    const row = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: transferBookingSelect,
    });

    if (!row) throw bookingNotFound();
    await this.assertCanAccessOwnBooking(actorId, row, 'read');

    if (row.paymentMethod !== PaymentMethod.transfer) {
      throw new AppError(
        409,
        'PAYMENT_METHOD_NOT_TRANSFER',
        'La reserva no se paga por transferencia.',
      );
    }

    if (row.status !== BookingStatus.pending_payment) {
      throw new AppError(
        409,
        'BOOKING_NOT_PENDING_PAYMENT',
        'La reserva no está pendiente de pago.',
      );
    }

    if (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now()) {
      throw new AppError(
        409,
        'BOOKING_EXPIRED',
        'El hold de la reserva expiró.',
      );
    }

    if (!row.transferKeySnapshot) {
      throw new AppError(
        409,
        'TRANSFER_KEY_NOT_AVAILABLE',
        'La reserva no tiene una llave de transferencia asociada.',
      );
    }

    return {
      bookingId: row.id,
      publicCode: row.publicCode,
      paymentMethod: row.paymentMethod,
      status: row.status,
      totalMinor: row.totalMinor.toString(),
      currency: row.currency,
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      transferKey: row.transferKeySnapshot,
    };
  }

  /**
   * Own cancellation: real Cerbos check plus ownership, status and the
   * starts-at window. Any deny is indistinguishable from a missing booking.
   */
  async cancelMine(
    actorId: string,
    bookingId: string,
  ): Promise<BookingResponse> {
    const row = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: bookingSelect,
    });

    if (!row) throw bookingNotFound();
    await this.assertCanAccessOwnBooking(actorId, row, 'cancel');
    await this.assertBookingDayOpen(row);
    assertCancellableByPlayer(row);

    const updated = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.booking.updateMany({
        where: {
          id: row.id,
          playerId: actorId,
          status: {
            in: [BookingStatus.pending_payment, BookingStatus.confirmed],
          },
        },
        data: { status: BookingStatus.cancelled },
      });

      if (changed.count === 0) {
        throw new AppError(
          409,
          'INVALID_STATE',
          'La reserva cambió de estado; no se puede cancelar.',
        );
      }

      return tx.booking.findUniqueOrThrow({
        where: { id: row.id },
        select: bookingSelect,
      });
    });

    logBookingAudit(this.logger, 'booking.cancelled', {
      actorId,
      bookingId: updated.id,
      establishmentId: updated.establishmentId,
      spaceId: updated.spaceId,
      status: updated.status,
    });

    void this.notifications.notifyCancelled(updated.id);
    // La cancelación es un hecho distinto de la creación: genera su propio
    // aviso persistente (kind = cancelled) con el mismo contenido de push.
    await this.bookingNotices.createForBooking(
      updated.id,
      BookingNoticeKind.cancelled,
    );

    return toBookingResponse(updated);
  }

  /**
   * Tenant list. The path establishment is ANDed with the Cerbos plan filter;
   * a staff/owner of another tenant never reaches this method (TenantGuard),
   * and platform-admin's ALWAYS_ALLOWED is still narrowed to the path.
   *
   * The optional `date` filter is interpreted as the local calendar day in the
   * establishment timezone, so it matches the daily agenda boundaries. `/me`
   * intentionally ignores it.
   */
  async listTenant(
    actorId: string,
    establishmentId: string,
    query: ListBookingsQueryDto,
  ): Promise<PaginatedBookingList<BookingResponse>> {
    const planFilter = await this.planFilter(actorId, establishmentId);
    if (planFilter === null) return emptyBookingListPage();

    const day = query.date
      ? await this.resolveEstablishmentDay(establishmentId, query.date)
      : null;

    const page = await findBookingListPage(this.prisma, {
      and: [
        planFilter,
        { establishmentId },
        ...(day
          ? [{ startsAt: { gte: day.startsAt, lt: day.endsAt } }]
          : []),
      ],
      query,
      select: bookingSelect,
    });
    return mapBookingListPage(page, toBookingResponse);
  }

  /**
   * Lee una reserva del tenant con correo y celular del jugador vía
   * `get_booking_with_player_contact`. El listado de reservas no incluye estos
   * campos; usa esta lectura cuando el panel necesita contactar al jugador.
   */
  async getWithPlayerContact(
    actorId: string,
    establishmentId: string,
    bookingId: string,
  ): Promise<BookingWithPlayerContactResponseDto> {
    const planFilter = await this.planFilter(actorId, establishmentId);
    if (planFilter === null) throw bookingNotFound();

    const rows = await this.prisma.$queryRaw<
      BookingWithPlayerContactDbRow[]
    >`
      SELECT *
      FROM get_booking_with_player_contact(
        ${establishmentId}::uuid,
        ${bookingId}::uuid
      )
    `;

    if (rows.length === 0) throw bookingNotFound();

    const visible = await this.prisma.booking.findFirst({
      where: { AND: [planFilter, { id: bookingId, establishmentId }] },
      select: { id: true },
    });
    if (!visible) throw bookingNotFound();

    return toBookingWithPlayerContact(rows[0]);
  }

  /**
   * Daily agenda for the operations team.
   *
   * The day is the local calendar date in the establishment timezone: a
   * booking at 23:30 local belongs to that date and never leaks into the next
   * one, even when both instants fall on the same UTC day. Every space of the
   * establishment is returned, including those without bookings, ordered by
   * name; bookings inside a space are ordered by `startsAt`.
   */
  async getAgenda(
    actorId: string,
    establishmentId: string,
    date: string,
  ): Promise<AgendaResponse> {
    const day = await this.resolveEstablishmentDay(establishmentId, date);
    const planFilter = await this.planFilter(actorId, establishmentId);

    // Fail closed: the route guard already requires `booking:read`, but a
    // denied plan must never fall back to an unfiltered query.
    if (planFilter === null) {
      return {
        date,
        timezone: day.timezone,
        currency: day.currency,
        spaces: [],
        totals: emptyAgendaTotals(),
      };
    }

    const [spaces, rows] = await Promise.all([
      this.prisma.space.findMany({
        where: { establishmentId },
        select: { id: true, name: true, slug: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.booking.findMany({
        where: {
          AND: [
            planFilter,
            { establishmentId },
            { startsAt: { gte: day.startsAt, lt: day.endsAt } },
          ],
        },
        select: agendaBookingSelect,
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      }),
    ]);

    const bySpace = new Map<string, AgendaBooking[]>();
    for (const row of rows) {
      const booking = toAgendaBooking(row);
      const bucket = bySpace.get(row.spaceId);
      if (bucket) bucket.push(booking);
      else bySpace.set(row.spaceId, [booking]);
    }

    const agendaSpaces: AgendaSpace[] = spaces.map((space) => ({
      id: space.id,
      name: space.name,
      slug: space.slug,
      bookings: bySpace.get(space.id) ?? [],
    }));

    // Totals are computed from the bookings actually returned, so they always
    // match the payload even if a row referenced a space outside the list.
    return {
      date,
      timezone: day.timezone,
      currency: day.currency,
      spaces: agendaSpaces,
      totals: computeAgendaTotals(agendaSpaces.flatMap((space) => space.bookings)),
    };
  }

  /**
   * Staff/owner status update. Only the documented graph is allowed, and a
   * suspended-in-time pending hold cannot be confirmed (BOOKING_EXPIRED).
   */
  async updateStatus(
    actorId: string,
    establishmentId: string,
    bookingId: string,
    targetStatus: BookingStatus,
  ): Promise<BookingResponse> {
    return this.transitionStatus(
      actorId,
      establishmentId,
      bookingId,
      targetStatus,
      'booking.status_changed',
    );
  }

  /**
   * `POST /establishments/:establishmentId/bookings/:bookingId/approve`.
   *
   * Aprobar desde el aviso es la misma transición a `confirmed` que
   * `PATCH .../status`, pero la ruta exige `booking:confirm` en lugar de
   * `booking:manage`. No duplica el grafo de estados ni las validaciones.
   */
  async approve(
    actorId: string,
    establishmentId: string,
    bookingId: string,
  ): Promise<BookingResponse> {
    return this.transitionStatus(
      actorId,
      establishmentId,
      bookingId,
      BookingStatus.confirmed,
      'booking.approved',
    );
  }

  /**
   * `POST /establishments/:establishmentId/bookings/:bookingId/deny`.
   *
   * Denegar desde el aviso es la misma transición a `cancelled` que
   * `PATCH .../status`, pero la ruta exige `booking:cancel` en lugar de
   * `booking:manage`. Al salir de los estados activos, la franja vuelve a
   * quedar libre para el predicado de exclusión.
   */
  async deny(
    actorId: string,
    establishmentId: string,
    bookingId: string,
  ): Promise<BookingResponse> {
    return this.transitionStatus(
      actorId,
      establishmentId,
      bookingId,
      BookingStatus.cancelled,
      'booking.denied',
    );
  }

  /**
   * `POST .../bookings/:bookingId/payment-reminder`.
   *
   * No cobra: ubica una reserva `pending_payment` con tarjeta y envía (o encola)
   * un push al jugador. El tenant solo puede dispararlo una vez cada cuatro horas
   * por reserva.
   */
  async sendPaymentReminder(
    actorId: string,
    establishmentId: string,
    bookingId: string,
    dto: SendPaymentReminderDto = {},
  ): Promise<PaymentReminderResponseDto> {
    void actorId;

    const override = dto.message?.trim();
    if (override && override.length > PAYMENT_REMINDER_MESSAGE_MAX_LEN) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `El mensaje no puede superar ${PAYMENT_REMINDER_MESSAGE_MAX_LEN} caracteres.`,
      );
    }

    const row = await this.prisma.booking.findFirst({
      where: { id: bookingId, establishmentId },
      select: {
        id: true,
        publicCode: true,
        status: true,
        paymentMethod: true,
        lastPaymentReminderAt: true,
        expiresAt: true,
        startsAt: true,
        totalMinor: true,
        currency: true,
        space: { select: { name: true } },
        establishment: {
          select: {
            name: true,
            timezone: true,
            paymentReminderMessageTemplate: true,
          },
        },
      },
    });

    if (!row) throw bookingNotFound();

    if (
      row.status !== BookingStatus.pending_payment ||
      row.paymentMethod !== PaymentMethod.card
    ) {
      throw new AppError(
        409,
        'INVALID_BOOKING_STATE',
        'Solo puedes recordar el cobro de reservas pendientes de pago con tarjeta.',
      );
    }

    if (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now()) {
      throw new AppError(
        409,
        'BOOKING_EXPIRED',
        'La reserva expiró y no se puede enviar el recordatorio.',
      );
    }

    const now = new Date();
    const cooldownSince = new Date(now.getTime() - PAYMENT_REMINDER_COOLDOWN_MS);

    if (
      row.lastPaymentReminderAt &&
      row.lastPaymentReminderAt.getTime() > cooldownSince.getTime()
    ) {
      const nextAllowedAt = new Date(
        row.lastPaymentReminderAt.getTime() + PAYMENT_REMINDER_COOLDOWN_MS,
      );
      throw new AppError(
        409,
        'PAYMENT_REMINDER_COOLDOWN',
        'Ya enviaste un recordatorio hace poco. Espera antes de reenviar.',
        { nextAllowedAt: nextAllowedAt.toISOString() },
      );
    }

    const template =
      override ?? row.establishment.paymentReminderMessageTemplate;
    const message = renderPaymentReminderMessage(template, {
      codigo: row.publicCode,
      cancha: row.space.name,
      sede: row.establishment.name,
      fecha: formatBookingDateTime(row.startsAt, row.establishment.timezone),
      monto: formatBookingAmount(row.totalMinor, row.currency),
    });

    const previousReminderAt = row.lastPaymentReminderAt;

    const claimed = await this.prisma.booking.updateMany({
      where: {
        id: row.id,
        establishmentId,
        status: BookingStatus.pending_payment,
        paymentMethod: PaymentMethod.card,
        lastPaymentReminderAt: previousReminderAt,
        OR: [
          { lastPaymentReminderAt: null },
          { lastPaymentReminderAt: { lte: cooldownSince } },
        ],
      },
      data: { lastPaymentReminderAt: now },
    });

    if (claimed.count === 0) {
      const latest = await this.prisma.booking.findUnique({
        where: { id: row.id },
        select: { lastPaymentReminderAt: true },
      });
      const last = latest?.lastPaymentReminderAt ?? row.lastPaymentReminderAt;
      const nextAllowedAt = last
        ? new Date(last.getTime() + PAYMENT_REMINDER_COOLDOWN_MS)
        : new Date(now.getTime() + PAYMENT_REMINDER_COOLDOWN_MS);
      throw new AppError(
        409,
        'PAYMENT_REMINDER_COOLDOWN',
        'Ya enviaste un recordatorio hace poco. Espera antes de reenviar.',
        { nextAllowedAt: nextAllowedAt.toISOString() },
      );
    }

    try {
      await this.notifications.notifyPaymentReminder(
        establishmentId,
        row.id,
        message,
      );
    } catch (error) {
      await revertBookingTimestampClaim(
        this.prisma,
        row.id,
        establishmentId,
        'lastPaymentReminderAt',
        now,
        previousReminderAt,
      );
      if (error instanceof AppError) throw error;
      throw new AppError(
        503,
        'PAYMENT_REMINDER_DELIVERY_FAILED',
        'No pudimos entregar el recordatorio. Intenta de nuevo en unos minutos.',
      );
    }

    const nextAllowedAt = new Date(now.getTime() + PAYMENT_REMINDER_COOLDOWN_MS);
    return {
      bookingId: row.id,
      publicCode: row.publicCode,
      sentAt: now.toISOString(),
      nextAllowedAt: nextAllowedAt.toISOString(),
    };
  }

  /**
   * `POST .../bookings/:bookingId/payment-link-email`.
   *
   * Reenvía al jugador el correo con el enlace público de pago. Máximo uno
   * cada cuatro horas por reserva (independiente del recordatorio push).
   */
  async sendPaymentLinkEmail(
    actorId: string,
    establishmentId: string,
    bookingId: string,
  ): Promise<PaymentLinkEmailResponseDto> {
    void actorId;

    const row = await this.prisma.booking.findFirst({
      where: { id: bookingId, establishmentId },
      select: {
        id: true,
        publicCode: true,
        status: true,
        paymentMethod: true,
        lastPaymentLinkEmailAt: true,
        expiresAt: true,
        player: { select: { email: true } },
      },
    });

    if (!row) throw bookingNotFound();

    if (
      row.status !== BookingStatus.pending_payment ||
      row.paymentMethod !== PaymentMethod.card
    ) {
      throw new AppError(
        409,
        'INVALID_BOOKING_STATE',
        'Solo puedes enviar el enlace por correo en reservas pendientes de pago con tarjeta.',
      );
    }

    if (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now()) {
      throw new AppError(
        409,
        'BOOKING_EXPIRED',
        'La reserva expiró y no se puede enviar el enlace de pago.',
      );
    }

    const now = new Date();
    const cooldownSince = new Date(
      now.getTime() - PAYMENT_LINK_EMAIL_COOLDOWN_MS,
    );

    if (
      row.lastPaymentLinkEmailAt &&
      row.lastPaymentLinkEmailAt.getTime() > cooldownSince.getTime()
    ) {
      const nextAllowedAt = new Date(
        row.lastPaymentLinkEmailAt.getTime() + PAYMENT_LINK_EMAIL_COOLDOWN_MS,
      );
      throw new AppError(
        409,
        'PAYMENT_LINK_EMAIL_COOLDOWN',
        'Ya enviaste el enlace por correo hace poco. Espera antes de reenviar.',
        { nextAllowedAt: nextAllowedAt.toISOString() },
      );
    }

    const claim = await claimPaymentLinkEmailCooldown(
      this.prisma,
      row.id,
      establishmentId,
      now,
    );

    if (!claim.claimed) {
      const latest = await this.prisma.booking.findUnique({
        where: { id: row.id },
        select: { lastPaymentLinkEmailAt: true },
      });
      const last = latest?.lastPaymentLinkEmailAt ?? row.lastPaymentLinkEmailAt;
      const nextAllowedAt = last
        ? new Date(last.getTime() + PAYMENT_LINK_EMAIL_COOLDOWN_MS)
        : new Date(now.getTime() + PAYMENT_LINK_EMAIL_COOLDOWN_MS);
      throw new AppError(
        409,
        'PAYMENT_LINK_EMAIL_COOLDOWN',
        'Ya enviaste el enlace por correo hace poco. Espera antes de reenviar.',
        { nextAllowedAt: nextAllowedAt.toISOString() },
      );
    }

    try {
      await this.notifications.deliverPaymentLinkEmail(row.id);
    } catch (error) {
      await revertBookingTimestampClaim(
        this.prisma,
        row.id,
        establishmentId,
        'lastPaymentLinkEmailAt',
        claim.claimedAt,
        claim.previousAt,
      );
      if (error instanceof AppError) throw error;
      throw new AppError(
        503,
        'EMAIL_DELIVERY_FAILED',
        'No pudimos enviar el correo. Intenta de nuevo en unos minutos.',
      );
    }

    const nextAllowedAt = new Date(
      now.getTime() + PAYMENT_LINK_EMAIL_COOLDOWN_MS,
    );
    return {
      bookingId: row.id,
      publicCode: row.publicCode,
      sentAt: now.toISOString(),
      nextAllowedAt: nextAllowedAt.toISOString(),
      sentToEmail: row.player.email,
    };
  }

  private async transitionStatus(
    actorId: string,
    establishmentId: string,
    bookingId: string,
    targetStatus: BookingStatus,
    auditEvent: string,
  ): Promise<BookingResponse> {
    const row = await this.prisma.booking.findFirst({
      where: { id: bookingId, establishmentId },
      select: bookingSelect,
    });

    if (!row) throw bookingNotFound();

    await this.assertBookingDayOpen(row);
    assertBookingTransition(row.status, targetStatus);

    if (
      row.status === BookingStatus.pending_payment &&
      targetStatus === BookingStatus.confirmed &&
      row.expiresAt !== null &&
      row.expiresAt.getTime() <= Date.now()
    ) {
      throw new AppError(
        409,
        'BOOKING_EXPIRED',
        'La reserva expiró y no se puede confirmar.',
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.booking.updateMany({
        where: {
          id: row.id,
          establishmentId,
          status: row.status,
        },
        data: { status: targetStatus },
      });

      if (changed.count === 0) {
        throw new AppError(
          409,
          'INVALID_STATE',
          'La reserva cambió de estado; recarga e intenta de nuevo.',
        );
      }

      return tx.booking.findUniqueOrThrow({
        where: { id: row.id },
        select: bookingSelect,
      });
    });

    logBookingAudit(this.logger, auditEvent, {
      actorId,
      bookingId: updated.id,
      establishmentId: updated.establishmentId,
      spaceId: updated.spaceId,
      fromStatus: row.status,
      toStatus: updated.status,
    });

    if (updated.status === BookingStatus.cancelled) {
      void this.notifications.notifyCancelled(updated.id);
      // Aviso interno propio de la cancelación (incluye la denegación, que es
      // la misma transición a `cancelled`).
      await this.bookingNotices.createForBooking(
        updated.id,
        BookingNoticeKind.cancelled,
      );
    }

    if (updated.status === BookingStatus.confirmed) {
      // Aprobar desde el aviso confirma la reserva: programa sus recordatorios.
      await this.scheduleReminders(updated.id);
    }

    return toBookingResponse(updated);
  }

  /** Programa recordatorios sin romper la operación que los origina. */
  private async scheduleReminders(bookingId: string): Promise<void> {
    try {
      await this.bookingReminders.scheduleForBooking(bookingId);
    } catch (error) {
      this.logger.raw.error(
        {
          event: 'booking_reminder.schedule_failed',
          bookingId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        },
        'booking_reminder_schedule_failed',
      );
    }
  }

  private async findSpaceForOwnBooking(
    spaceId: string,
  ): Promise<{ id: string; establishmentId: string }> {
    const space = await this.prisma.space.findUnique({
      where: { id: spaceId },
      select: { id: true, establishmentId: true },
    });

    if (!space) throw spaceNotFound();
    return space;
  }

  private async findSpaceForTenantBooking(
    spaceId: string,
    establishmentId: string,
  ): Promise<{ id: string; establishmentId: string }> {
    const space = await this.prisma.space.findFirst({
      where: { id: spaceId, establishmentId },
      select: { id: true, establishmentId: true },
    });

    // Q6: a space from another tenant is 404, never a 201/500. The composite
    // FK is only the database backstop.
    if (!space) throw spaceNotFound();
    return space;
  }

  private async assertActivePlayer(playerId: string): Promise<void> {
    const player = await this.prisma.user.findUnique({
      where: { id: playerId },
      select: { status: true },
    });

    if (!player || player.status !== UserStatus.active) {
      throw new AppError(
        404,
        'USER_NOT_FOUND',
        'El jugador indicado no existe o no está activo.',
      );
    }
  }

  /**
   * F-06: `/me` detail/cancel must let the PDP evaluate the real booking, not
   * the synthetic `playerId` injected by the guard. The explicit ownership
   * check keeps `/me` scoped to the caller even for platform-admin.
   */
  private async assertCanAccessOwnBooking(
    actorId: string,
    row: BookingRow,
    action: 'read' | 'cancel',
  ): Promise<void> {
    const principal = await this.permissions.resolve(actorId);
    const allowed = await this.authorization.can(
      principal,
      'booking',
      action,
      {
        id: row.id,
        playerId: row.playerId,
        establishmentId: row.establishmentId,
        status: row.status,
        startsAt: row.startsAt.toISOString(),
        endsAt: row.endsAt.toISOString(),
      },
    );

    if (!allowed || row.playerId !== actorId) {
      throw bookingNotFound();
    }
  }

  /**
   * Bloqueo operativo del cierre: mientras el día local de la reserva tenga un
   * cierre vigente (no reabierto), no se puede crear, mover ni cancelar. La
   * zona horaria se lee de la sede porque la reserva solo guarda el instante.
   */
  private async assertBookingDayOpen(row: BookingRow): Promise<void> {
    const establishment = await this.prisma.establishment.findUnique({
      where: { id: row.establishmentId },
      select: { timezone: true },
    });

    if (!establishment) throw establishmentNotFound();

    await assertDayOpenForInstant(
      this.prisma,
      row.establishmentId,
      row.startsAt,
      establishment.timezone,
    );
  }

  /**
   * Valida el código antes de abrir la transacción para dar un error claro y
   * no bloquear la fila del código si la franja no es reservable. La autoridad
   * final sigue siendo el UPDATE condicional dentro de `insertBooking`.
   */
  private async resolveDiscount(
    establishmentId: string,
    rawCode: string | undefined,
    baseMinor: bigint,
  ): Promise<{ id: string; code: string; percentage: number } | null> {
    if (!rawCode) return null;

    const discount = await this.discountCodes.resolveForBooking(
      establishmentId,
      rawCode,
      baseMinor,
    );
    return {
      id: discount.id,
      code: discount.code,
      percentage: discount.percentage,
    };
  }

  /**
   * Generates T5 slots for the local date of `startsAt` and requires the exact
   * generated slot. Price and currency come only from that slot.
   */
  private async resolveBookableSlot(params: {
    spaceId: string;
    establishmentId?: string;
    startsAtIso: string;
    endsAtIso: string;
  }): Promise<ResolvedSlot> {
    const space = await this.prisma.space.findFirst({
      where: {
        id: params.spaceId,
        ...(params.establishmentId
          ? { establishmentId: params.establishmentId }
          : {}),
      },
      select: {
        id: true,
        establishmentId: true,
        slotMinutes: true,
        bufferMinutes: true,
        basePriceMinor: true,
        status: true,
        establishment: {
          select: {
            timezone: true,
            currency: true,
            status: true,
          },
        },
        operatingHours: {
          select: {
            dayOfWeek: true,
            opensAtMinutes: true,
            closesAtMinutes: true,
          },
        },
        priceRules: {
          select: {
            id: true,
            dayOfWeek: true,
            startsAtMinutes: true,
            endsAtMinutes: true,
            amountMinor: true,
            currency: true,
            priority: true,
          },
        },
      },
    });

    if (!space || space.status !== SpaceStatus.active) {
      throw spaceNotFound();
    }

    // F-02: a pending/suspended establishment must not receive new bookings
    // through either the own or the tenant route. The response is the same
    // 404 as a missing space so the tenant state is not disclosed.
    if (space.establishment.status !== EstablishmentStatus.active) {
      throw establishmentNotFound();
    }

    const timezone = space.establishment.timezone;
    const startsAt = new Date(params.startsAtIso);
    const localDate = toDateOnly(getZonedDateTimeParts(startsAt, timezone));

    const exception = await this.prisma.scheduleException.findFirst({
      where: {
        spaceId: space.id,
        date: new Date(`${localDate}T00:00:00.000Z`),
      },
      select: {
        isClosed: true,
        opensAtMinutes: true,
        closesAtMinutes: true,
        reason: true,
      },
    });

    const allSlots = this.slots.generate({
      space: {
        id: space.id,
        slotMinutes: space.slotMinutes,
        bufferMinutes: space.bufferMinutes,
        basePriceMinor: space.basePriceMinor,
      },
      timezone,
      date: localDate,
      currency: space.establishment.currency,
      operatingHours: space.operatingHours,
      exception: toSlotException(exception, localDate),
      priceRules: space.priceRules,
    });

    const range = findRequestedRange(
      allSlots,
      params.startsAtIso,
      params.endsAtIso,
      space.bufferMinutes,
    );

    if (!range) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'startsAt/endsAt no corresponden a una franja disponible del horario.',
        [
          {
            field: 'startsAt',
            constraints: ['isGeneratedSlot'],
          },
        ],
      );
    }

    return {
      spaceId: space.id,
      establishmentId: space.establishmentId,
      startsAtIso: range.startsAt,
      endsAtIso: range.endsAt,
      startsAt: new Date(range.startsAt),
      endsAt: new Date(range.endsAt),
      // Suma de las franjas cubiertas: el importe siempre lo calcula el
      // servidor, también cuando la reserva abarca varias franjas.
      totalMinor: BigInt(range.priceMinor),
      currency: range.currency,
      timezone,
      localDate,
      allSlots,
    };
  }


  /**
   * Resolves the local calendar day of an establishment to real UTC instants
   * using the establishment timezone (DST included). A `YYYY-MM-DD` string
   * that is not a real calendar date is a 400 before any query runs.
   */
  private async resolveEstablishmentDay(
    establishmentId: string,
    date: string,
  ): Promise<{
    timezone: string;
    currency: string;
    startsAt: Date;
    endsAt: Date;
  }> {
    assertDateOnly(date);

    const establishment = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: { timezone: true, currency: true },
    });

    if (!establishment) throw establishmentNotFound();

    return {
      timezone: establishment.timezone,
      currency: establishment.currency,
      startsAt: wallClockToUtc(date, 0, establishment.timezone).instant,
      // 1440 means midnight at the start of the next local day, so a 23:30
      // booking stays inside this date and a 00:30 booking does not.
      endsAt: wallClockToUtc(date, 1440, establishment.timezone).instant,
    };
  }

  private async planFilter(
    actorId: string,
    establishmentId: string | null,
  ): Promise<Prisma.BookingWhereInput | null> {
    const principal = await this.permissions.resolve(
      actorId,
      establishmentId ?? undefined,
    );
    const plan = await this.authorization.plan(principal, 'booking', 'read');

    const converted = queryPlanToPrisma({
      queryPlan: planForPrismaAdapter(plan) as PlanResourcesResponseShape,
      model: 'Booking',
      datamodel: Prisma.dmmf.datamodel,
    }) as
      | { kind: 'KIND_ALWAYS_ALLOWED' }
      | { kind: 'KIND_ALWAYS_DENIED' }
      | { kind: 'KIND_CONDITIONAL'; filters: unknown };

    switch (converted.kind) {
      case 'KIND_ALWAYS_DENIED':
        return null;
      case 'KIND_ALWAYS_ALLOWED':
        return {};
      case 'KIND_CONDITIONAL':
        return converted.filters as Prisma.BookingWhereInput;
    }

    // Fail closed if the adapter ever returns an unknown plan kind.
    return null;
  }

}

function normalizeRequestTimes(
  startsAt: string,
  endsAt: string,
): { startsAtIso: string; endsAtIso: string } {
  const start = new Date(startsAt);
  const end = new Date(endsAt);

  if (!Number.isFinite(start.getTime())) {
    throw invalidInstant('startsAt');
  }
  if (!Number.isFinite(end.getTime())) {
    throw invalidInstant('endsAt');
  }

  const startsAtIso = start.toISOString();
  const endsAtIso = end.toISOString();

  if (end.getTime() <= start.getTime()) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'endsAt debe ser posterior a startsAt.',
      [{ field: 'endsAt', constraints: ['isAfterStartsAt'] }],
    );
  }

  return { startsAtIso, endsAtIso };
}

function invalidInstant(field: string): AppError {
  return new AppError(
    400,
    'VALIDATION_ERROR',
    `${field} debe ser un instante ISO-8601 válido.`,
    [{ field, constraints: ['isIso8601'] }],
  );
}

/**
 * F-01: rejects a fresh booking whose slot already started, allowing only the
 * documented 30-second clock tolerance.
 */
export function assertStartsAtNotInPast(
  startsAt: Date,
  now: Date = new Date(),
): void {
  if (startsAt.getTime() <= now.getTime() - BOOKING_START_TOLERANCE_MS) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'startsAt debe ser una franja futura.',
      [{ field: 'startsAt', constraints: ['isFuture'] }],
    );
  }
}

function assertCancellableByPlayer(row: BookingRow): void {
  if (
    row.status === BookingStatus.pending_payment &&
    row.expiresAt !== null &&
    row.expiresAt.getTime() <= Date.now()
  ) {
    throw new AppError(
      409,
      'BOOKING_EXPIRED',
      'El hold de la reserva expiró.',
    );
  }

  if (
    row.status !== BookingStatus.pending_payment &&
    row.status !== BookingStatus.confirmed
  ) {
    throw new AppError(
      409,
      'INVALID_STATE',
      'La reserva ya no se puede cancelar en su estado actual.',
    );
  }

  if (row.startsAt.getTime() <= Date.now()) {
    throw new AppError(
      409,
      'CANCELLATION_WINDOW_CLOSED',
      'La reserva ya comenzó; no se puede cancelar.',
    );
  }
}

type BookingWithPlayerContactDbRow = {
  id: string;
  public_code: string;
  establishment_id: string;
  space_id: string;
  player_id: string;
  created_by_user_id: string;
  starts_at: Date;
  ends_at: Date;
  status: BookingStatus;
  payment_method: PaymentMethod;
  total_minor: bigint;
  currency: string;
  expires_at: Date | null;
  last_payment_reminder_at: Date | null;
  last_payment_link_email_at: Date | null;
  created_at: Date;
  updated_at: Date;
  player_email: string;
  player_phone: string | null;
};

function toBookingWithPlayerContact(
  row: BookingWithPlayerContactDbRow,
): BookingWithPlayerContactResponseDto {
  return {
    id: row.id,
    publicCode: row.public_code,
    establishmentId: row.establishment_id,
    spaceId: row.space_id,
    playerId: row.player_id,
    createdByUserId: row.created_by_user_id,
    startsAt: row.starts_at.toISOString(),
    endsAt: row.ends_at.toISOString(),
    status: row.status,
    paymentMethod: row.payment_method,
    totalMinor: row.total_minor.toString(),
    currency: row.currency,
    expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
    lastPaymentReminderAt: row.last_payment_reminder_at
      ? row.last_payment_reminder_at.toISOString()
      : null,
    lastPaymentLinkEmailAt: row.last_payment_link_email_at
      ? row.last_payment_link_email_at.toISOString()
      : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    playerEmail: row.player_email,
    playerPhone: row.player_phone?.trim() || null,
  };
}

function toAgendaBooking(row: AgendaBookingRow): AgendaBooking {
  return {
    id: row.id,
    publicCode: row.publicCode,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    status: row.status,
    totalMinor: row.totalMinor.toString(),
    currency: row.currency,
    player: {
      id: row.player.id,
      displayName: row.player.profile?.displayName ?? null,
      email: row.player.email,
    },
    space: {
      id: row.space.id,
      name: row.space.name,
      slug: row.space.slug,
    },
  };
}

function emptyAgendaTotals(): AgendaTotals {
  return {
    bookings: 0,
    revenueMinor: '0',
    byStatus: Object.fromEntries(
      Object.values(BookingStatus).map((status) => [status, 0]),
    ) as Record<BookingStatus, number>,
  };
}

/**
 * Revenue counts only the statuses that represent money the venue keeps or
 * expects: a cancelled/expired hold and a pending payment are excluded, while
 * `no_show` still counts because the venue charges it. `byStatus` counts every
 * returned booking, so the totals always reconcile with the payload.
 */
function computeAgendaTotals(bookings: AgendaBooking[]): AgendaTotals {
  const totals = emptyAgendaTotals();
  let revenueMinor = 0n;

  for (const booking of bookings) {
    totals.bookings += 1;
    totals.byStatus[booking.status] += 1;
    if (AGENDA_REVENUE_STATUSES.has(booking.status)) {
      revenueMinor += BigInt(booking.totalMinor);
    }
  }

  totals.revenueMinor = revenueMinor.toString();
  return totals;
}

function assertDateOnly(date: string): void {
  if (!isValidDateOnly(date)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'date debe ser una fecha válida en formato YYYY-MM-DD.',
      [{ field: 'date', constraints: ['isCalendarDate'] }],
    );
  }
}

function toDateOnly(parts: {
  year: number;
  month: number;
  day: number;
}): string {
  return [
    String(parts.year).padStart(4, '0'),
    String(parts.month).padStart(2, '0'),
    String(parts.day).padStart(2, '0'),
  ].join('-');
}

/**
 * La excepción de horario se guarda por fecha local; el generador recibe la
 * misma forma con la fecha ya resuelta y sin campos de la fila que no usa.
 */
function toSlotException(
  exception: Omit<SlotScheduleException, 'date'> | null,
  localDate: string,
): SlotScheduleException | null {
  if (!exception) return null;
  return { ...exception, date: localDate };
}

/**
 * The Cerbos HTTP API returns the protobuf JSON shape: the condition is
 * wrapped in `{ expression: ... }` and variables are `{ variable: "..." }`.
 * `@cerbos/orm-prisma` expects the SDK shape (`condition` operand plus
 * `{ name: "..." }` variables), so the boundary converts it. The SDK does the
 * same mapping internally; this project uses a native `fetch` transport.
 */
function planForPrismaAdapter(plan: unknown): unknown {
  if (!isRecord(plan)) return plan;
  if (plan.kind !== 'KIND_CONDITIONAL') return plan;

  return { ...plan, condition: toPrismaPlanOperand(plan.condition) };
}

function toPrismaPlanOperand(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(toPrismaPlanOperand);
  if (!isRecord(node)) return node;

  if (typeof node.variable === 'string') {
    return { name: node.variable };
  }

  if (isRecord(node.expression)) {
    return toPrismaPlanOperand(node.expression);
  }

  if (Array.isArray(node.operands)) {
    return {
      ...node,
      operands: node.operands.map(toPrismaPlanOperand),
    };
  }

  return node;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function bookingNotFound(): AppError {
  return new AppError(
    404,
    'BOOKING_NOT_FOUND',
    'La reserva no existe.',
  );
}
