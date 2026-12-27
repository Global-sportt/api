import { AppError } from '@/common/errors/app-error';
import {
  normalizeNationalId,
  parseBirthDate,
  requireTrimmedText,
} from '@/modules/users/profile-validation';
import { PROFILE_PHONE, SHORT_DISPLAY_NAME } from './mocks/user-fixtures';


describe('profile-validation', () => {
  it('normaliza y valida la cédula', () => {
    expect(normalizeNationalId(' 1.012.345.678 ')).toBe(PROFILE_PHONE);
    expect(() => normalizeNationalId('12345')).toThrow(AppError);
  });

  it('valida la fecha de nacimiento y edad mínima', () => {
    const date = parseBirthDate('1990-01-15');
    expect(date.toISOString().slice(0, 10)).toBe('1990-01-15');
    expect(() => parseBirthDate('2030-01-01')).toThrow(AppError);
  });

  it('rechaza null y tipos que no son texto sin romper el proceso', () => {
    for (const raw of [null, undefined, 0, {}, []]) {
      let error: unknown;
      try {
        parseBirthDate(raw);
      } catch (caught) {
        error = caught;
      }

      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).getStatus()).toBe(400);
    }
  });

  it('exige texto no vacío en campos de perfil', () => {
    expect(requireTrimmedText(' Ana ', 'firstName', 80)).toBe(SHORT_DISPLAY_NAME);
    expect(() => requireTrimmedText('   ', 'firstName', 80)).toThrow(AppError);
  });
});