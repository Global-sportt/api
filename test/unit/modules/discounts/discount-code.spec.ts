import {
  applyDiscount,
  isDiscountCodeRedeemable,
  isValidDiscountPercentage,
  normalizeDiscountCode,
} from '@/modules/discounts/discount-code';

const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_ESTABLISHMENT_ID = '99999999-9999-4999-8999-999999999999';
const NOW = new Date('2026-12-13T12:00:00.000Z');

function code(overrides: Record<string, unknown> = {}) {
  return {
    establishmentId: ESTABLISHMENT_ID,
    percentage: 10,
    validFrom: new Date('2026-12-01T00:00:00.000Z'),
    validUntil: new Date('2026-12-31T23:59:59.000Z'),
    active: true,
    usedAt: null,
    ...overrides,
  };
}

describe('CU-17tj301jmkp/q — descuento porcentual sobre la tarifa del servidor', () => {
  it('aplica 10 % a una tarifa de 100000: descuento 10000 y total 90000', () => {
    const amounts = applyDiscount(100_000n, 10);

    expect(amounts.discountMinor).toBe(10_000n);
    expect(amounts.totalMinor).toBe(90_000n);
    expect(amounts.baseMinor).toBe(100_000n);
  });

  it('redondea el descuento hacia abajo para no descontar de más', () => {
    // 3 % de 999 = 29.97 -> 29; el cliente paga 970.
    expect(applyDiscount(999n, 3).discountMinor).toBe(29n);
    expect(applyDiscount(999n, 3).totalMinor).toBe(970n);
  });

  it('con 100 % el total es 0 y nunca negativo', () => {
    expect(applyDiscount(100_000n, 100).totalMinor).toBe(0n);
  });

  it.each([0, -1, 101, 10.5])('rechaza el porcentaje fuera de rango %p', (percentage) => {
    expect(() => applyDiscount(100_000n, percentage)).toThrow(RangeError);
  });

  it('solo acepta enteros entre 1 y 100', () => {
    expect(isValidDiscountPercentage(1)).toBe(true);
    expect(isValidDiscountPercentage(100)).toBe(true);
    expect(isValidDiscountPercentage(0)).toBe(false);
    expect(isValidDiscountPercentage(101)).toBe(false);
    expect(isValidDiscountPercentage(7.5)).toBe(false);
  });

  it('normaliza el código sin distinguir mayúsculas ni espacios', () => {
    expect(normalizeDiscountCode('  verano10 ')).toBe('VERANO10');
  });
});

describe('CU-17tj301jmkr — el código solo descuenta si es propio, vigente y no usado', () => {
  it('acepta un código vigente de la misma sede sin usar', () => {
    expect(isDiscountCodeRedeemable(code(), ESTABLISHMENT_ID, NOW)).toBe(true);
  });

  it('rechaza un código de otra sede (ajeno)', () => {
    expect(isDiscountCodeRedeemable(code(), OTHER_ESTABLISHMENT_ID, NOW)).toBe(
      false,
    );
  });

  it('rechaza un código vencido', () => {
    const expired = code({ validUntil: new Date('2026-12-12T00:00:00.000Z') });
    expect(isDiscountCodeRedeemable(expired, ESTABLISHMENT_ID, NOW)).toBe(false);
  });

  it('rechaza un código que todavía no empieza', () => {
    const future = code({ validFrom: new Date('2026-12-14T00:00:00.000Z') });
    expect(isDiscountCodeRedeemable(future, ESTABLISHMENT_ID, NOW)).toBe(false);
  });

  it('rechaza un código ya usado', () => {
    const used = code({ usedAt: new Date('2026-12-13T10:00:00.000Z') });
    expect(isDiscountCodeRedeemable(used, ESTABLISHMENT_ID, NOW)).toBe(false);
  });

  it('rechaza un código desactivado', () => {
    const inactive = code({ active: false });
    expect(isDiscountCodeRedeemable(inactive, ESTABLISHMENT_ID, NOW)).toBe(
      false,
    );
  });

  it('rechaza un código inexistente', () => {
    expect(isDiscountCodeRedeemable(null, ESTABLISHMENT_ID, NOW)).toBe(false);
  });
});
