import { PaymentMethod } from '@prisma/client';
import {
  cashDifferenceMinor,
  shiftCashSummary,
} from './shift-cash';

describe('shiftCashSummary', () => {
  it('separa ganancia y efectivo esperado', () => {
    const summary = shiftCashSummary({
      openingCashMinor: 50_000n,
      salesTotalMinor: 100_000n,
      cashSalesMinor: 70_000n,
      cashAdjustmentsMinor: -2_000n,
      withdrawalsTotalMinor: 10_000n,
    });

    expect(summary.shiftTotalMinor).toBe(150_000n);
    expect(summary.profitMinor).toBe(100_000n);
    expect(summary.expectedCashMinor).toBe(108_000n);
    expect(cashDifferenceMinor(100_000n, summary.expectedCashMinor)).toBe(-8_000n);
  });

  it('no mezcla transferencias en el efectivo esperado', () => {
    const summary = shiftCashSummary({
      openingCashMinor: 0n,
      salesTotalMinor: 30_000n,
      cashSalesMinor: 0n,
      cashAdjustmentsMinor: 0n,
      withdrawalsTotalMinor: 0n,
    });

    expect(summary.expectedCashMinor).toBe(0n);
    expect(summary.profitMinor).toBe(30_000n);
    expect(PaymentMethod.transfer).toBe('transfer');
  });
});
