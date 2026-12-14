import type { BookingStatus, PaymentMethod } from '@prisma/client';

/**
 * One row of the booking payment ledger. `cancelledAt` is not a stored column:
 * it is derived from `updatedAt` for cancelled bookings, because the status
 * change is the only cancellation timestamp the schema keeps.
 */
export interface PaginatedPaymentLedger {
  items: PaymentLedgerEntry[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface PaymentLedgerEntry {
  bookingId: string;
  publicCode: string;
  espacio: { id: string; name: string };
  jugador: { id: string; displayName: string | null };
  startsAt: string;
  endsAt: string;
  status: BookingStatus;
  paymentMethod: PaymentMethod;
  /** Importe final cobrado, ya con el descuento restado. */
  totalMinor: string;
  /** Descuento guardado en la reserva; original = totalMinor + discountMinor. */
  discountMinor: string;
  currency: string;
  cancelledAt: string | null;
}

export interface PaymentMethodTotal {
  count: number;
  totalMinor: string;
}

export interface PaymentMethodTotals {
  cash: PaymentMethodTotal;
  transfer: PaymentMethodTotal;
  card: PaymentMethodTotal;
}

export interface PaymentsStatusGroup {
  byMethod: PaymentMethodTotals;
  total: PaymentMethodTotal;
}

/**
 * Range summary. `totalBookings` counts every booking whose `startsAt` falls
 * in the range, so `collected.total.count + cancelled.total.count +
 * pendingPayment.count + expired.count` always equals it.
 */
/**
 * Vista unificada para el panel de recaudo: movimientos del rango más totales
 * cobrados (confirmed, checked_in, completed, no_show) por método de pago.
 */
export interface PaymentsRecaudoResponse {
  from: string;
  to: string;
  timezone: string;
  currency: string;
  totalsByPaymentMethod: PaymentMethodTotals;
  cancelledInRange: PaymentMethodTotal;
  movements: PaymentLedgerEntry[];
  nextCursor: string | null;
  hasMore: boolean;
  /** Presente cuando la petición incluye `includeSummary=true`. */
  summary?: PaymentsSummary;
}

export interface PaymentsSummary {
  from: string;
  to: string;
  timezone: string;
  currency: string;
  totalBookings: number;
  collected: PaymentsStatusGroup;
  cancelled: PaymentsStatusGroup;
  pendingPayment: PaymentMethodTotal;
  expired: PaymentMethodTotal;
}

/**
 * Flat `(status, paymentMethod)` bucket. Viene de
 * `get_establishment_payment_movements` o de agregación en memoria.
 */
export interface PaymentGroup {
  status: BookingStatus;
  paymentMethod: PaymentMethod;
  count: number;
  totalMinor: bigint;
}
