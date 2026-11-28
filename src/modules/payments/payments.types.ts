import type { BookingStatus, PaymentMethod } from '@prisma/client';

/**
 * One row of the booking payment ledger. `cancelledAt` is not a stored column:
 * it is derived from `updatedAt` for cancelled bookings, because the status
 * change is the only cancellation timestamp the schema keeps.
 */
export interface PaymentLedgerEntry {
  bookingId: string;
  publicCode: string;
  espacio: { id: string; name: string };
  jugador: { id: string; displayName: string | null };
  startsAt: string;
  endsAt: string;
  status: BookingStatus;
  paymentMethod: PaymentMethod;
  totalMinor: string;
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

/** Flat projection of a Prisma `groupBy(status, paymentMethod)` row. */
export interface PaymentGroup {
  status: BookingStatus;
  paymentMethod: PaymentMethod;
  count: number;
  totalMinor: bigint;
}
