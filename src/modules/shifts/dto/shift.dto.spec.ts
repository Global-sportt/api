import { validateSync } from 'class-validator';
import { CloseShiftDto, CreateShiftDto, CreateShiftWithdrawalDto } from './shift.dto';

describe('Importes de caja', () => {
  it.each([
    [new CreateShiftDto(), 'openingCashMinor', 0],
    [new CloseShiftDto(), 'countedCashMinor', 0],
    [new CreateShiftWithdrawalDto(), 'amountMinor', 1],
  ] as const)('valida el rango de %p (%s)', (dto, key, min) => {
    const valid = (amount: number) =>
      !validateSync(Object.assign(dto, { [key]: amount })).some((e) => e.property === key);
    expect(valid(min)).toBe(true);
    expect(valid(min - 1)).toBe(false);
    expect(valid(Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(valid(Number.MAX_SAFE_INTEGER + 1)).toBe(false);
  });
});
