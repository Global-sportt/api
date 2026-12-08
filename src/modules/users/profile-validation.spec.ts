import { AppError } from '@/common/errors/app-error';
import {
  normalizeNationalId,
  parseBirthDate,
  requireTrimmedText,
} from './profile-validation';

describe('profile-validation', () => {
  it('normaliza y valida la cédula', () => {
    expect(normalizeNationalId(' 1.012.345.678 ')).toBe('1012345678');
    expect(() => normalizeNationalId('12345')).toThrow(AppError);
  });

  it('valida la fecha de nacimiento y edad mínima', () => {
    const date = parseBirthDate('1990-01-15');
    expect(date.toISOString().slice(0, 10)).toBe('1990-01-15');
    expect(() => parseBirthDate('2030-01-01')).toThrow(AppError);
  });

  it('exige texto no vacío en campos de perfil', () => {
    expect(requireTrimmedText(' Ana ', 'firstName', 80)).toBe('Ana');
    expect(() => requireTrimmedText('   ', 'firstName', 80)).toThrow(AppError);
  });
});