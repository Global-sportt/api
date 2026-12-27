import { BookingStatus, PaymentMethod } from '@prisma/client';
import {
  sumShiftAdjustments,
  summarizeShiftBookings,
} from '@/modules/shifts/shift-snapshot';

describe('summarizeShiftBookings', () => {
  it('suma reservas computables, separa canceladas y agrupa por método', () => {
    const snapshot = summarizeShiftBookings([
      {
        status: BookingStatus.confirmed,
        totalMinor: 50_000n,
        paymentMethod: PaymentMethod.cash,
      },
      {
        status: BookingStatus.completed,
        totalMinor: 30_000n,
        paymentMethod: PaymentMethod.transfer,
      },
      {
        status: BookingStatus.no_show,
        totalMinor: 20_000n,
        paymentMethod: PaymentMethod.cash,
      },
      {
        status: BookingStatus.cancelled,
        totalMinor: 90_000n,
        paymentMethod: PaymentMethod.card,
      },
      {
        status: BookingStatus.expired,
        totalMinor: 40_000n,
        paymentMethod: PaymentMethod.cash,
      },
      {
        status: BookingStatus.pending_payment,
        totalMinor: 10_000n,
        paymentMethod: PaymentMethod.card,
      },
    ]);

    expect(snapshot).toEqual({
      bookingsCount: 3,
      noShowCount: 1,
      cancelledCount: 1,
      totalMinor: 100_000n,
      paymentTotals: [
        {
          paymentMethod: PaymentMethod.cash,
          bookingsCount: 2,
          totalMinor: 70_000n,
        },
        {
          paymentMethod: PaymentMethod.transfer,
          bookingsCount: 1,
          totalMinor: 30_000n,
        },
      ],
    });
  });

  it('no inventa métodos sin ingresos computables', () => {
    const snapshot = summarizeShiftBookings([
      {
        status: BookingStatus.cancelled,
        totalMinor: 10_000n,
        paymentMethod: PaymentMethod.card,
      },
    ]);

    expect(snapshot.paymentTotals).toEqual([]);
    expect(snapshot.bookingsCount).toBe(0);
    expect(snapshot.totalMinor).toBe(0n);
  });
});

describe('sumShiftAdjustments', () => {
  it('suma con signo, incluidos faltantes negativos', () => {
    expect(
      sumShiftAdjustments([{ amountMinor: -5_000n }, { amountMinor: 3_000n }]),
    ).toBe(-2_000n);
    expect(sumShiftAdjustments([])).toBe(0n);
  });
});
