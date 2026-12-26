import { AppError } from '@/common/errors/app-error';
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

function fitsBigInt(value: bigint): boolean {
  return value >= -(2n ** 63n) && value < 2n ** 63n;
}

export function storedCashBalances(expected: bigint, difference: bigint) {
  return {
    expectedCashMinor: fitsBigInt(expected) ? expected : null,
    expectedCashWide: fitsBigInt(expected) ? null : expected.toString(),
    cashDifferenceMinor: fitsBigInt(difference) ? difference : null,
    cashDifferenceWide: fitsBigInt(difference) ? null : difference.toString(),
  };
}

/** Verificar antes de enviar los agregados a las columnas BIGINT de PostgreSQL. */
export function requireCashRange(values: readonly bigint[]): void {
  if (values.some((v) => !fitsBigInt(v))) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Los importes de caja del cierre exceden el rango permitido.',
    );
  }
}
