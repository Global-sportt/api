import { BookingStatus, PaymentMethod, Prisma } from '@prisma/client';
import { ownBookingSelect } from '@/modules/bookings/own-booking-response';
import { BOOKING_ID, USER_ID, ESTABLISHMENT_ID, SPACE_ID, COURT_NAME, VENUE_NAME, TIMEZONE, CURRENCY } from './booking-fixtures';

export function ownBookingFixture(): Prisma.BookingGetPayload<{ select: typeof ownBookingSelect }> {
  const now = new Date('2027-01-04T12:00:00.000Z');
  return {
    id: BOOKING_ID, publicCode: 'BKOWNPAYMENT', establishmentId: ESTABLISHMENT_ID,
    spaceId: SPACE_ID, playerId: USER_ID, createdByUserId: USER_ID,
    startsAt: now, endsAt: now, status: BookingStatus.confirmed,
    paymentMethod: PaymentMethod.card, totalMinor: 25000n, discountCode: null,
    discountPercent: null, discountMinor: 0n, currency: CURRENCY,
    idempotencyKey: null, requestHash: null, expiresAt: null,
    lastPaymentReminderAt: null, lastPaymentLinkEmailAt: null,
    createdAt: now, updatedAt: now, matchSchedule: null,
    establishment: { name: VENUE_NAME, slug: 'sede-norte', timezone: TIMEZONE },
    space: { name: COURT_NAME, slug: 'cancha-1' }, cardPayments: [], credit: null,
  };
}
export const creditAmounts = { totalMinor: 25000n, partialMinor: 10000n };
