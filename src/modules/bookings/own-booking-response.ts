import { Prisma } from '@prisma/client';
import { bookingSelect, toBookingResponse } from './booking-row';

/** Player-facing payment summary. Never includes the transfer key or provider credentials. */
export const ownBookingSelect = {
  ...bookingSelect,
  establishment: { select: { name: true, slug: true, timezone: true } },
  space: { select: { name: true, slug: true } },
  cardPayments: {
    select: { status: true },
    orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }],
    take: 1,
  },
  credit: { select: { totalMinor: true, paidMinor: true } },
} satisfies Prisma.BookingSelect;

type OwnBookingRow = Prisma.BookingGetPayload<{ select: typeof ownBookingSelect }>;

function ownPaymentStatus(row: OwnBookingRow): string | null {
  if (row.paymentMethod === 'card') return row.cardPayments?.[0]?.status ?? 'pending';
  const credit = row.credit;
  if (!credit) return null;
  if (credit.paidMinor >= credit.totalMinor) return 'paid';
  return credit.paidMinor > 0n ? 'partial' : 'pending';
}

export function toOwnBookingResponse(row: OwnBookingRow) {
  return {
    ...toBookingResponse(row),
    establishment: row.establishment,
    space: row.space,
    paymentStatus: ownPaymentStatus(row),
  };
}
