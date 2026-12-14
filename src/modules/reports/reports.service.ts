import { Injectable } from '@nestjs/common';
import { BookingStatus, PaymentMethod, Prisma } from '@prisma/client';
import { PermissionResolver } from '@/common/authz/permission-resolver.service';
import { AppError } from '@/common/errors/app-error';
import {
  getZonedDateTimeParts,
  wallClockToUtc,
} from '@/common/time/zoned-time';
import { PrismaService } from '@/prisma/prisma.service';
import type { MonthlyReportQueryDto } from './dto/monthly-report-query.dto';
import { REPORT_MONTH_PATTERN } from './reports.constants';

/**
 * Monthly report of one establishment (owner dashboard).
 *
 * Contract:
 * - The month is a local calendar month in the establishment timezone; by
 *   default the current local month of the establishment, never the server
 *   month.
 * - The report is restricted to the owner of that establishment and the
 *   platform-admin (Maestro) when it selects the establishment. The route
 *   already requires `report:read`; this service narrows the audience because
 *   staff also holds that permission and must not see the owner summary.
 * - `nonCancelled` groups every status except `cancelled` by the payment method
 *   stored on the booking and sums the final value (`totalMinor`).
 * - `cancelled` is reported apart and keeps the original transaction value
 *   (`totalMinor` is never zeroed on cancellation) and its method.
 * - Money is single-currency: the aggregates only add bookings whose
 *   `currency` is the establishment currency, which is the one published in
 *   `period.currency`. A historical booking in another currency still appears
 *   in the list (with its own `currency`) but never contributes to the totals.
 * - The booking list includes cancelled rows and carries court, local date,
 *   local time range, customer, original/discount/final amounts, method and
 *   status. `discountMinor` is the amount persisted on the booking and
 *   `originalMinor` is reconstructed as `totalMinor + discountMinor`; a
 *   cancellation keeps both, so the original transaction value stays visible.
 * - Isolation is the `establishmentId` filter of every query: the day, the
 *   aggregates and the totals can never include another establishment.
 * - No N+1: one establishment read plus one booking read with `space` and
 *   `player` included; aggregates are computed in memory from those rows.
 */

export interface ReportMethodTotals {
  count: number;
  amountMinor: string;
}

export interface ReportPaymentBreakdown {
  cash: ReportMethodTotals;
  transfer: ReportMethodTotals;
  card: ReportMethodTotals;
}

export interface MonthlyReportBooking {
  id: string;
  publicCode: string;
  space: { id: string; name: string };
  /** Local calendar date of the slot in the establishment timezone. */
  date: string;
  /** Local `HH:MM` of the slot start. */
  startTime: string;
  /** Local `HH:MM` of the slot end. */
  endTime: string;
  startsAt: string;
  endsAt: string;
  customer: {
    id: string;
    displayName: string | null;
    email: string;
  };
  originalMinor: string;
  discountMinor: string;
  finalMinor: string;
  paymentMethod: PaymentMethod;
  status: BookingStatus;
  currency: string;
}

export interface MonthlyReportResponse {
  month: string;
  period: {
    from: string;
    to: string;
    timezone: string;
    currency: string;
  };
  summary: {
    nonCancelled: ReportPaymentSummary;
    cancelled: ReportPaymentSummary;
  };
  bookings: MonthlyReportBooking[];
}

export interface ReportPaymentSummary {
  count: number;
  amountMinor: string;
  byPaymentMethod: ReportPaymentBreakdown;
}

/** Period plus the UTC instants used by the booking query. */
export interface ResolvedReportMonth {
  /** `YYYY-MM` in the establishment timezone. */
  month: string;
  /** First local calendar date of the month (`YYYY-MM-01`). */
  from: string;
  /** Last local calendar date of the month (`YYYY-MM-DD`). */
  to: string;
  timezone: string;
  /** Inclusive instant of `from` 00:00 local. */
  startsAt: Date;
  /** Exclusive instant of the first day of the next month, 00:00 local. */
  endsAt: Date;
}

const monthlyReportBookingSelect = {
  id: true,
  publicCode: true,
  startsAt: true,
  endsAt: true,
  status: true,
  paymentMethod: true,
  totalMinor: true,
  discountMinor: true,
  currency: true,
  space: { select: { id: true, name: true } },
  player: {
    select: {
      id: true,
      email: true,
      profile: { select: { displayName: true } },
    },
  },
} satisfies Prisma.BookingSelect;

type MonthlyReportBookingRow = Prisma.BookingGetPayload<{
  select: typeof monthlyReportBookingSelect;
}>;

type MethodAccumulator = { count: number; amountMinor: bigint };

@Injectable()
export class MonthlyReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionResolver,
  ) {}

  async getMonthlyReport(
    actorId: string,
    establishmentId: string,
    query: MonthlyReportQueryDto,
    now: Date = new Date(),
  ): Promise<MonthlyReportResponse> {
    const establishment = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: { timezone: true, currency: true },
    });

    if (!establishment) {
      throw new AppError(
        404,
        'ESTABLISHMENT_NOT_FOUND',
        'El establecimiento no existe.',
      );
    }

    const principal = await this.permissions.resolve(actorId, establishmentId);
    if (principal.role !== 'owner' && principal.role !== 'platform_admin') {
      throw new AppError(
        403,
        'REPORT_FORBIDDEN',
        'El resumen mensual está disponible solo para el dueño de la sede.',
      );
    }

    const month = resolveReportMonth(
      query.month,
      establishment.timezone,
      now,
    );

    const rows = await this.prisma.booking.findMany({
      where: {
        establishmentId,
        startsAt: { gte: month.startsAt, lt: month.endsAt },
      },
      select: monthlyReportBookingSelect,
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });

    const nonCancelled = emptyMethodAccumulator();
    const cancelled = emptyMethodAccumulator();
    const bookings: MonthlyReportBooking[] = [];

    for (const row of rows) {
      // El resumen es dinero de una sola moneda (la de la sede, que es la que
      // informa `period.currency`): sumar importes de monedas distintas en el
      // mismo acumulado daría un total sin significado. La reserva sigue
      // apareciendo en el listado con su propia moneda.
      const inReportCurrency = row.currency === establishment.currency;
      if (inReportCurrency) {
        const bucket =
          row.status === BookingStatus.cancelled ? cancelled : nonCancelled;
        const totals = bucket[row.paymentMethod];
        totals.count += 1;
        totals.amountMinor += row.totalMinor;
      }

      bookings.push(toMonthlyReportBooking(row, establishment.timezone));
    }

    return {
      month: month.month,
      period: {
        from: month.from,
        to: month.to,
        timezone: month.timezone,
        currency: establishment.currency,
      },
      summary: {
        nonCancelled: toPaymentSummary(nonCancelled),
        cancelled: toPaymentSummary(cancelled),
      },
      bookings,
    };
  }
}

/**
 * Resolves the requested local month.
 *
 * `month` is `YYYY-MM`; when absent the current month in `timezone` is used,
 * so a server in UTC at 2026-01-01 02:00 still reports December for a Bogota
 * establishment. Invalid months surface as `400 VALIDATION_ERROR`.
 */
export function resolveReportMonth(
  month: string | undefined,
  timezone: string,
  now: Date = new Date(),
): ResolvedReportMonth {
  const local = getZonedDateTimeParts(now, timezone);
  const selected = month ?? `${local.year}-${pad2(local.month)}`;
  const match = REPORT_MONTH_PATTERN.exec(selected);

  if (!match) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'month debe ser un mes válido en formato YYYY-MM.',
      [{ field: 'month', constraints: ['monthFormat'] }],
    );
  }

  const year = Number(match[1]);
  const monthNumber = Number(match[2]);
  const from = `${match[1]}-${match[2]}-01`;
  // Pure calendar arithmetic: `Date.UTC` maps years 0–99 to 1900–1999, so it
  // cannot be used to derive the last day of an arbitrary `YYYY` selector.
  const to = `${match[1]}-${match[2]}-${pad2(daysInMonth(year, monthNumber))}`;

  return {
    month: selected,
    from,
    to,
    timezone,
    startsAt: wallClockToUtc(from, 0, timezone).instant,
    // 24:00 of the last local day is 00:00 of the first day of the next month,
    // so the previous month ends exclusively there: a 23:59 booking still
    // belongs to this month and 00:00 does not.
    endsAt: wallClockToUtc(to, 1440, timezone).instant,
  };
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leap ? 29 : 28;
  }

  return [31, 0, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

function emptyMethodAccumulator(): Record<PaymentMethod, MethodAccumulator> {
  return {
    [PaymentMethod.cash]: { count: 0, amountMinor: 0n },
    [PaymentMethod.transfer]: { count: 0, amountMinor: 0n },
    [PaymentMethod.card]: { count: 0, amountMinor: 0n },
  };
}

function toPaymentSummary(
  accumulator: Record<PaymentMethod, MethodAccumulator>,
): ReportPaymentSummary {
  return {
    count:
      accumulator.cash.count +
      accumulator.transfer.count +
      accumulator.card.count,
    amountMinor: (
      accumulator.cash.amountMinor +
      accumulator.transfer.amountMinor +
      accumulator.card.amountMinor
    ).toString(),
    byPaymentMethod: {
      cash: toMethodTotals(accumulator.cash),
      transfer: toMethodTotals(accumulator.transfer),
      card: toMethodTotals(accumulator.card),
    },
  };
}

function toMethodTotals(totals: MethodAccumulator): ReportMethodTotals {
  return { count: totals.count, amountMinor: totals.amountMinor.toString() };
}

function toMonthlyReportBooking(
  row: MonthlyReportBookingRow,
  timezone: string,
): MonthlyReportBooking {
  const start = toLocalSlotTime(row.startsAt, timezone);
  const end = toLocalSlotTime(row.endsAt, timezone);
  // `totalMinor` ya es el importe final cobrado y `discountMinor` el monto
  // restado de la tarifa original; el valor original se reconstruye con ambos.
  const discountMinor = row.discountMinor;
  const finalMinor = row.totalMinor;

  return {
    id: row.id,
    publicCode: row.publicCode,
    space: { id: row.space.id, name: row.space.name },
    date: start.date,
    startTime: start.time,
    endTime: end.time,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    customer: {
      id: row.player.id,
      displayName: row.player.profile?.displayName ?? null,
      email: row.player.email,
    },
    originalMinor: (finalMinor + discountMinor).toString(),
    discountMinor: discountMinor.toString(),
    finalMinor: finalMinor.toString(),
    paymentMethod: row.paymentMethod,
    status: row.status,
    currency: row.currency,
  };
}

function toLocalSlotTime(
  instant: Date,
  timezone: string,
): { date: string; time: string } {
  const parts = getZonedDateTimeParts(instant, timezone);
  return {
    date: `${pad4(parts.year)}-${pad2(parts.month)}-${pad2(parts.day)}`,
    time: `${pad2(parts.hour)}:${pad2(parts.minute)}`,
  };
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function pad4(value: number): string {
  return String(value).padStart(4, '0');
}
