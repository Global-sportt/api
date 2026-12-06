import { Injectable } from '@nestjs/common';
import { BookingStatus, PaymentMethod } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import {
  getZonedDateTimeParts,
  parseDateOnly,
  wallClockToUtc,
} from '@/common/time/zoned-time';
import { PrismaService } from '@/prisma/prisma.service';
import type { ListPaymentsQueryDto } from './dto/list-payments-query.dto';
import type { PaymentsPeriodQueryDto } from './dto/payments-period-query.dto';
import {
  collectedTotalsByMethodFromSql,
  movementRowsFromLedgerSql,
  paymentGroupsFromLedgerSql,
  queryEstablishmentPaymentMovements,
  type PaymentLedgerMovementRow,
} from './payments-ledger.function';
import {
  PAYMENTS_MOVEMENTS_DEFAULT_LIMIT,
  PAYMENTS_MOVEMENTS_MAX_LIMIT,
} from './payments.constants';
import {
  decodePaymentMovementCursor,
  encodePaymentMovementCursor,
} from './payments-movement-cursor';
import type {
  PaginatedPaymentLedger,
  PaymentGroup,
  PaymentLedgerEntry,
  PaymentMethodTotals,
  PaymentsRecaudoResponse,
  PaymentsSummary,
} from './payments.types';
import type { PaymentLedgerMovementJson } from './payments-ledger.function';

/** Inclusive range ceiling, aligned with the platform dashboard. */
export const PAYMENTS_MAX_RANGE_DAYS = 366;

/**
 * Statuses that represent money the venue keeps or expects. Cancelled,
 * expired and pending holds are reported separately.
 */
export const COLLECTED_BOOKING_STATUSES: readonly BookingStatus[] = [
  BookingStatus.confirmed,
  BookingStatus.checked_in,
  BookingStatus.completed,
  BookingStatus.no_show,
];

const COLLECTED_STATUS_SET = new Set<BookingStatus>(
  COLLECTED_BOOKING_STATUSES,
);

const PAYMENT_METHODS: readonly PaymentMethod[] = [
  PaymentMethod.cash,
  PaymentMethod.transfer,
  PaymentMethod.card,
];

export interface ResolvedPaymentsPeriod {
  from: string;
  to: string;
  timezone: string;
  /** Inclusive instant of `from` 00:00 local. */
  fromInstant: Date;
  /** Exclusive instant of the day after `to`, 00:00 local. */
  toInstant: Date;
}

interface PaymentsContext {
  period: ResolvedPaymentsPeriod;
  currency: string;
}

interface MethodAccumulator {
  count: number;
  totalMinor: bigint;
}

type MethodAccumulators = Record<PaymentMethod, MethodAccumulator>;

/**
 * Booking payment ledger for a single establishment. Reads go through the SQL
 * function `get_establishment_payment_movements`, which joins space and player
 * in one round trip and returns optional movement rows plus period totals.
 *
 * Date contract: `from` and `to` are local calendar days (`YYYY-MM-DD`) in the
 * establishment timezone and both bounds are inclusive. The query filters on
 * `startsAt` using the half-open instant range `[from 00:00, to+1 00:00)`, so a
 * booking at 23:30 local belongs to that local day. When omitted, `to` is the
 * current local day and `from` is the first day of `to`'s calendar month, which
 * makes the default the current calendar month through today.
 *
 * Tenant isolation: every query is filtered by the `establishmentId` taken
 * from the route. `TenantGuard` and the Cerbos `report:read` check already
 * reject foreign tenants and players before this service runs.
 */
@Injectable()
export class PaymentsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    establishmentId: string,
    query: ListPaymentsQueryDto,
    now: Date = new Date(),
  ): Promise<PaginatedPaymentLedger> {
    const { period } = await this.resolveContext(establishmentId, query, now);
    const pageSize = resolveMovementPageSize(query.limit);
    const cursor = cursorFromQuery(query.cursor);

    const ledger = await queryEstablishmentPaymentMovements(this.prisma, {
      establishmentId,
      paymentMethod: query.paymentMethod,
      fromInstant: period.fromInstant,
      toInstant: period.toInstant,
      status: query.status,
      spaceId: query.spaceId,
      includeMovements: true,
      includeGroups: false,
      includeCollectedTotals: false,
      movementsLimit: pageSize + 1,
      ...cursor,
    });

    const page = movementPageFromJson(ledger.movements, pageSize);

    return {
      items: movementRowsFromLedgerSql(page.items).map(toPaymentLedgerEntry),
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
    };
  }

  /**
   * Recaudo en una sola respuesta: filas del ledger y totales cobrados por
   * método (efectivo, transferencia, tarjeta) en el mismo rango local.
   */
  async recaudo(
    establishmentId: string,
    query: ListPaymentsQueryDto,
    now: Date = new Date(),
  ): Promise<PaymentsRecaudoResponse> {
    const { period, currency } = await this.resolveContext(
      establishmentId,
      query,
      now,
    );

    const pageSize = resolveMovementPageSize(query.limit);
    const cursor = cursorFromQuery(query.cursor);

    const ledger = await queryEstablishmentPaymentMovements(this.prisma, {
      establishmentId,
      paymentMethod: query.paymentMethod,
      fromInstant: period.fromInstant,
      toInstant: period.toInstant,
      status: query.status,
      spaceId: query.spaceId,
      includeMovements: true,
      includeGroups: false,
      includeCollectedTotals: true,
      movementsLimit: pageSize + 1,
      ...cursor,
    });

    const totalsByMethod = collectedTotalsByMethodFromSql(
      ledger.totals_by_payment_method,
    );
    const page = movementPageFromJson(ledger.movements, pageSize);
    const cancelled = ledger.cancelled_in_range;

    return {
      from: period.from,
      to: period.to,
      timezone: period.timezone,
      currency,
      totalsByPaymentMethod: {
        cash: totalsByMethod.cash,
        transfer: totalsByMethod.transfer,
        card: totalsByMethod.card,
      },
      cancelledInRange: {
        count: cancelled?.count ?? 0,
        totalMinor: cancelled?.total_minor ?? '0',
      },
      movements: movementRowsFromLedgerSql(page.items).map(
        toPaymentLedgerEntry,
      ),
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
    };
  }

  async summary(
    establishmentId: string,
    query: PaymentsPeriodQueryDto,
    now: Date = new Date(),
  ): Promise<PaymentsSummary> {
    const { period, currency } = await this.resolveContext(
      establishmentId,
      query,
      now,
    );

    const ledger = await queryEstablishmentPaymentMovements(this.prisma, {
      establishmentId,
      fromInstant: period.fromInstant,
      toInstant: period.toInstant,
      includeMovements: false,
      includeGroups: true,
      includeCollectedTotals: false,
    });

    return summarizePaymentGroups(
      paymentGroupsFromLedgerSql(ledger.groups),
      {
        from: period.from,
        to: period.to,
        timezone: period.timezone,
      },
      currency,
    );
  }

  private async resolveContext(
    establishmentId: string,
    query: PaymentsPeriodQueryDto,
    now: Date,
  ): Promise<PaymentsContext> {
    const establishment = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: { timezone: true, currency: true },
    });

    // The TenantGuard already answered 404 for an unknown establishment; this
    // keeps the service safe when called outside HTTP (tests, jobs).
    if (!establishment) {
      throw new AppError(
        404,
        'ESTABLISHMENT_NOT_FOUND',
        'El establecimiento no existe.',
      );
    }

    return {
      period: resolvePaymentsPeriod(
        query.from,
        query.to,
        establishment.timezone,
        now,
      ),
      currency: establishment.currency,
    };
  }
}

/**
 * Resolves the local range. `to` defaults to today and `from` to the first day
 * of `to`'s month. Invalid calendar dates, `from > to` and ranges over 366
 * days are `400 VALIDATION_ERROR`.
 */
export function resolvePaymentsPeriod(
  from: string | undefined,
  to: string | undefined,
  timezone: string,
  now: Date = new Date(),
): ResolvedPaymentsPeriod {
  const today = toDateOnly(getZonedDateTimeParts(now, timezone));
  const toDate = to ?? today;

  if (!parseDateOnly(toDate)) throw invalidPeriodField('to');

  const fromDate = from ?? firstDayOfMonth(toDate);
  if (!parseDateOnly(fromDate)) throw invalidPeriodField('from');

  const fromDay = utcDayNumber(fromDate);
  const toDay = utcDayNumber(toDate);

  if (fromDay > toDay) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'from no puede ser posterior a to.',
      [{ field: 'from', constraints: ['fromBeforeTo'] }],
    );
  }

  const days = toDay - fromDay + 1;
  if (days > PAYMENTS_MAX_RANGE_DAYS) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `El periodo no puede superar ${PAYMENTS_MAX_RANGE_DAYS} días.`,
      [{ field: 'to', constraints: ['maxPeriodDays'] }],
    );
  }

  return {
    from: fromDate,
    to: toDate,
    timezone,
    fromInstant: wallClockToUtc(fromDate, 0, timezone).instant,
    toInstant: wallClockToUtc(toDate, 1440, timezone).instant,
  };
}

/**
 * Pure aggregation over the `(status, paymentMethod)` groups returned by
 * las agrupaciones devueltas por `get_establishment_payment_movements`.
 * Money is accumulated as `bigint` and only serialized at the
 * boundary; `collected.total` is derived from the method buckets so the
 * breakdown always reconciles with the total.
 */
export function summarizePaymentGroups(
  groups: readonly PaymentGroup[],
  period: { from: string; to: string; timezone: string },
  currency: string,
): PaymentsSummary {
  const collectedByMethod = emptyMethodAccumulators();
  const cancelledByMethod = emptyMethodAccumulators();
  const pendingPayment: MethodAccumulator = { count: 0, totalMinor: 0n };
  const expired: MethodAccumulator = { count: 0, totalMinor: 0n };
  let totalBookings = 0;

  for (const group of groups) {
    totalBookings += group.count;

    if (COLLECTED_STATUS_SET.has(group.status)) {
      addGroup(collectedByMethod, group);
    } else if (group.status === BookingStatus.cancelled) {
      addGroup(cancelledByMethod, group);
    } else if (group.status === BookingStatus.pending_payment) {
      pendingPayment.count += group.count;
      pendingPayment.totalMinor += group.totalMinor;
    } else if (group.status === BookingStatus.expired) {
      expired.count += group.count;
      expired.totalMinor += group.totalMinor;
    }
  }

  return {
    from: period.from,
    to: period.to,
    timezone: period.timezone,
    currency,
    totalBookings,
    collected: {
      byMethod: methodTotalsToResponse(collectedByMethod),
      total: methodAccumulatorToResponse(
        sumMethodAccumulators(collectedByMethod),
      ),
    },
    cancelled: {
      byMethod: methodTotalsToResponse(cancelledByMethod),
      total: methodAccumulatorToResponse(
        sumMethodAccumulators(cancelledByMethod),
      ),
    },
    pendingPayment: methodAccumulatorToResponse(pendingPayment),
    expired: methodAccumulatorToResponse(expired),
  };
}

function resolveMovementPageSize(limit?: number): number {
  const requested = limit ?? PAYMENTS_MOVEMENTS_DEFAULT_LIMIT;
  return Math.min(Math.max(requested, 1), PAYMENTS_MOVEMENTS_MAX_LIMIT);
}

function cursorFromQuery(cursor?: string): {
  cursorStartsAt?: Date;
  cursorBookingId?: string;
} {
  if (!cursor) {
    return {};
  }
  const decoded = decodePaymentMovementCursor(cursor);
  return {
    cursorStartsAt: new Date(decoded.startsAt),
    cursorBookingId: decoded.bookingId,
  };
}

function movementPageFromJson(
  movements: PaymentLedgerMovementJson[],
  pageSize: number,
): {
  items: PaymentLedgerMovementJson[];
  hasMore: boolean;
  nextCursor: string | null;
} {
  const hasMore = movements.length > pageSize;
  const items = hasMore ? movements.slice(0, pageSize) : movements;
  const last = items.at(-1);
  const nextCursor =
    hasMore && last
      ? encodePaymentMovementCursor({
          startsAt: last.starts_at,
          bookingId: last.booking_id,
        })
      : null;
  return { items, hasMore, nextCursor };
}

function toPaymentLedgerEntry(row: PaymentLedgerMovementRow): PaymentLedgerEntry {
  return {
    bookingId: row.id,
    publicCode: row.publicCode,
    espacio: { id: row.space.id, name: row.space.name },
    jugador: {
      id: row.player.id,
      displayName: row.player.profile?.displayName ?? null,
    },
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    status: row.status,
    paymentMethod: row.paymentMethod,
    totalMinor: row.totalMinor.toString(),
    currency: row.currency,
    // `updatedAt` is the last status change; for a cancelled row it is the
    // cancellation timestamp. The schema does not store a dedicated column.
    cancelledAt:
      row.status === BookingStatus.cancelled
        ? row.updatedAt.toISOString()
        : null,
  };
}

function emptyMethodAccumulators(): MethodAccumulators {
  return {
    [PaymentMethod.cash]: { count: 0, totalMinor: 0n },
    [PaymentMethod.transfer]: { count: 0, totalMinor: 0n },
    [PaymentMethod.card]: { count: 0, totalMinor: 0n },
  };
}

function addGroup(
  accumulators: MethodAccumulators,
  group: PaymentGroup,
): void {
  const bucket = accumulators[group.paymentMethod];
  bucket.count += group.count;
  bucket.totalMinor += group.totalMinor;
}

function sumMethodAccumulators(
  accumulators: MethodAccumulators,
): MethodAccumulator {
  return PAYMENT_METHODS.reduce<MethodAccumulator>(
    (total, method) => ({
      count: total.count + accumulators[method].count,
      totalMinor: total.totalMinor + accumulators[method].totalMinor,
    }),
    { count: 0, totalMinor: 0n },
  );
}

function methodTotalsToResponse(
  accumulators: MethodAccumulators,
): PaymentMethodTotals {
  return {
    cash: methodAccumulatorToResponse(accumulators[PaymentMethod.cash]),
    transfer: methodAccumulatorToResponse(accumulators[PaymentMethod.transfer]),
    card: methodAccumulatorToResponse(accumulators[PaymentMethod.card]),
  };
}

function methodAccumulatorToResponse(accumulator: MethodAccumulator): {
  count: number;
  totalMinor: string;
} {
  return {
    count: accumulator.count,
    totalMinor: accumulator.totalMinor.toString(),
  };
}

function invalidPeriodField(field: 'from' | 'to'): AppError {
  return new AppError(
    400,
    'VALIDATION_ERROR',
    `${field} debe ser una fecha válida en formato YYYY-MM-DD.`,
    [{ field, constraints: ['isDateOnly'] }],
  );
}

function firstDayOfMonth(date: string): string {
  return `${date.slice(0, 7)}-01`;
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

/** Days since 1970-01-01 for a validated `YYYY-MM-DD` local date. */
function utcDayNumber(date: string): number {
  const parts = parseDateOnly(date);
  if (!parts) {
    throw new RangeError(`Fecha inválida: ${date}.`);
  }

  const probe = new Date(0);
  probe.setUTCHours(0, 0, 0, 0);
  probe.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  return Math.floor(probe.getTime() / 86_400_000);
}
