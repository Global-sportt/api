import { CardPaymentStatus, PaymentMethod } from '@prisma/client';
import { toOwnBookingResponse } from '@/modules/bookings/own-booking-response';
import { ownBookingFixture, creditAmounts } from './mocks/own-booking-fixtures';

describe('own booking payment contract', () => {
  it.each(Object.values(CardPaymentStatus))('returns the stored card result %s without inferring payment from confirmation', (status) => {
    const row = ownBookingFixture();
    row.cardPayments = [{ status }];
    const response = toOwnBookingResponse(row);
    expect(response.paymentStatus).toBe(status);
    expect(response.establishment).toEqual(row.establishment);
    expect(response.space).toEqual(row.space);
    expect(response).not.toHaveProperty('cardPayments');
    expect(response).not.toHaveProperty('transferKeySnapshot');
  });
  it('reports pending before a card attempt exists', () => {
    expect(toOwnBookingResponse(ownBookingFixture()).paymentStatus).toBe('pending');
  });
  it.each([PaymentMethod.cash, PaymentMethod.transfer])('does not invent payment for %s', (method) => {
    const row = ownBookingFixture(); row.paymentMethod = method;
    expect(toOwnBookingResponse(row).paymentStatus).toBeNull();
    row.credit = { totalMinor: creditAmounts.totalMinor, paidMinor: 0n };
    expect(toOwnBookingResponse(row).paymentStatus).toBe('pending');
    row.credit.paidMinor = creditAmounts.partialMinor;
    expect(toOwnBookingResponse(row).paymentStatus).toBe('partial');
    row.credit.paidMinor = creditAmounts.totalMinor;
    expect(toOwnBookingResponse(row).paymentStatus).toBe('paid');
  });
});
