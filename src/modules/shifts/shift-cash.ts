import { PaymentMethod } from '@prisma/client';

export interface ShiftCashInput {
  openingCashMinor: bigint;
  salesTotalMinor: bigint;
  cashSalesMinor: bigint;
  cashAdjustmentsMinor: bigint;
  withdrawalsTotalMinor: bigint;
}

export interface ShiftCashSummary {
  shiftTotalMinor: bigint;
  profitMinor: bigint;
  expectedCashMinor: bigint;
}

/**
 * Totales de caja del turno.
 *
 * Total del turno = base inicial + ventas. Ganancia = total − base.
 * Efectivo esperado = base + ventas en efectivo + ajustes de efectivo − retiros.
 */
export function shiftCashSummary(input: ShiftCashInput): ShiftCashSummary {
  const shiftTotalMinor = input.openingCashMinor + input.salesTotalMinor;
  return {
    shiftTotalMinor,
    profitMinor: shiftTotalMinor - input.openingCashMinor,
    expectedCashMinor:
      input.openingCashMinor +
      input.cashSalesMinor +
      input.cashAdjustmentsMinor -
      input.withdrawalsTotalMinor,
  };
}

export function cashDifferenceMinor(
  countedCashMinor: bigint,
  expectedCashMinor: bigint,
): bigint {
  return countedCashMinor - expectedCashMinor;
}

export function cashSalesMinor(
  paymentTotals: ReadonlyArray<{ paymentMethod: PaymentMethod; totalMinor: bigint }>,
): bigint {
  return paymentTotals
    .filter((row) => row.paymentMethod === PaymentMethod.cash)
    .reduce((total, row) => total + row.totalMinor, 0n);
}

export function cashAdjustmentsMinor(
  adjustments: ReadonlyArray<{ paymentMethod: PaymentMethod; amountMinor: bigint }>,
): bigint {
  return adjustments
    .filter((row) => row.paymentMethod === PaymentMethod.cash)
    .reduce((total, row) => total + row.amountMinor, 0n);
}

export function withdrawalsTotalMinor(
  withdrawals: ReadonlyArray<{ amountMinor: bigint }>,
): bigint {
  return withdrawals.reduce((total, row) => total + row.amountMinor, 0n);
}
