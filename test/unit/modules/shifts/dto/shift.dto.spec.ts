import { validateSync } from 'class-validator';
import {
  CloseShiftDto,
  CreateShiftDto,
  CreateShiftWithdrawalDto,
} from '@/modules/shifts/dto/shift.dto';

describe('Importes de caja', () => {
  it('admite cadenas decimales exactas hasta el máximo de BIGINT', () => {
    const valid = (countedCashMinor: unknown) => !validateSync(
      Object.assign(new CloseShiftDto(), { countedCashMinor }),
    ).some((error) => error.property === 'countedCashMinor');
    for (const value of ['0', '9007199254740993', '9223372036854775807']) expect(valid(value)).toBe(true);
    for (const value of ['9223372036854775808', '1e5', '01', '-1', '1.2', '', null, true, []]) {
      expect(valid(value)).toBe(false);
    }
  });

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
