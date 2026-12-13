import { BookingStatus, PaymentMethod } from '@prisma/client';

/**
 * Estados que entran en la foto del turno. `no_show` consumió la franja y
 * suma; `cancelled` se informa aparte y nunca suma al total; `expired` y
 * `pending_payment` no son ingresos.
 */
const INCLUDED_STATUSES: readonly BookingStatus[] = [
  BookingStatus.confirmed,
  BookingStatus.checked_in,
  BookingStatus.completed,
  BookingStatus.no_show,
];

const INCLUDED_STATUS_SET = new Set<BookingStatus>(INCLUDED_STATUSES);

export interface ShiftBookingRow {
  status: BookingStatus;
  totalMinor: bigint;
  paymentMethod: PaymentMethod;
}

export interface ShiftPaymentTotal {
  paymentMethod: PaymentMethod;
  bookingsCount: number;
  totalMinor: bigint;
}

export interface ShiftSnapshot {
  bookingsCount: number;
  noShowCount: number;
  cancelledCount: number;
  totalMinor: bigint;
  paymentTotals: ShiftPaymentTotal[];
}

/**
 * Resume las reservas de un turno con la misma regla que el cierre diario,
 * pero acotada al intervalo del turno y agrupada por método de pago. Es pura
 * para poder verificarla sin base de datos.
 */
export function summarizeShiftBookings(
  rows: readonly ShiftBookingRow[],
): ShiftSnapshot {
  const perMethod = new Map<PaymentMethod, ShiftPaymentTotal>();
  let bookingsCount = 0;
  let noShowCount = 0;
  let cancelledCount = 0;
  let totalMinor = 0n;

  for (const row of rows) {
    if (row.status === BookingStatus.cancelled) {
      cancelledCount += 1;
      continue;
    }

    if (!INCLUDED_STATUS_SET.has(row.status)) continue;

    const current = perMethod.get(row.paymentMethod) ?? {
      paymentMethod: row.paymentMethod,
      bookingsCount: 0,
      totalMinor: 0n,
    };

    current.bookingsCount += 1;
    current.totalMinor += row.totalMinor;
    perMethod.set(row.paymentMethod, current);

    bookingsCount += 1;
    totalMinor += row.totalMinor;
    if (row.status === BookingStatus.no_show) noShowCount += 1;
  }

  return {
    bookingsCount,
    noShowCount,
    cancelledCount,
    totalMinor,
    paymentTotals: [...perMethod.values()].sort((a, b) =>
      a.paymentMethod.localeCompare(b.paymentMethod),
    ),
  };
}

export interface ShiftAdjustmentRow {
  amountMinor: bigint;
}

/** Suma con signo de los ajustes manuales de caja (puede ser negativa). */
export function sumShiftAdjustments(
  adjustments: readonly ShiftAdjustmentRow[],
): bigint {
  return adjustments.reduce((total, row) => total + row.amountMinor, 0n);
}
