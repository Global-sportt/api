import {
  nationalMobileDigits,
  normalizeColombianMobile,
} from '@/common/phone/phone-number';

describe('normalizeColombianMobile', () => {
  it('normaliza el celular a 57 + 10 dígitos', () => {
    expect(normalizeColombianMobile('3001234567')).toBe('573001234567');
    expect(normalizeColombianMobile('300 123 4567')).toBe('573001234567');
    expect(normalizeColombianMobile('+57 (300) 123-4567')).toBe('573001234567');
    expect(normalizeColombianMobile('0057 300 123 4567')).toBe('573001234567');
    expect(normalizeColombianMobile('573001234567')).toBe('573001234567');
  });

  it('rechaza lo que no es un celular colombiano', () => {
    // Una cédula de 10 dígitos no empieza por 3 y no es un celular.
    expect(normalizeColombianMobile('1012345678')).toBeNull();
    expect(normalizeColombianMobile('30012345')).toBeNull();
    expect(normalizeColombianMobile('30012345678')).toBeNull();
    expect(normalizeColombianMobile('+1 300 123 4567')).toBeNull();
    expect(normalizeColombianMobile('0049 30 12345678')).toBeNull();
    expect(normalizeColombianMobile('')).toBeNull();
    expect(normalizeColombianMobile(null)).toBeNull();
    expect(normalizeColombianMobile(undefined)).toBeNull();
  });

  it('extrae los diez dígitos nacionales del celular normalizado', () => {
    expect(nationalMobileDigits('573001234567')).toBe('3001234567');
  });
});
