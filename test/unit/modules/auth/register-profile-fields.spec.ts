import { ProfileSex } from '@prisma/client';
import {
  buildRegisterProfileFields,
} from '@/modules/auth/register-profile-fields';

describe('buildRegisterProfileFields', () => {
  it('normaliza y compone el perfil del registro', () => {
    const fields = buildRegisterProfileFields({
      email: 'a@example.com',
      password: 'frase-segura-2026',
      firstName: ' Ana ',
      lastName: ' Pérez ',
      nationalId: '1234567890',
      residenceAddress: 'Calle 1',
      residenceCity: 'Bogotá',
      residenceCountry: 'CO',
      residenceCityCode: '11001',
      birthDate: '1990-01-15',
      sex: ProfileSex.femenino,
    });

    expect(fields.firstName).toBe('Ana');
    expect(fields.lastName).toBe('Pérez');
    expect(fields.displayName).toBe('Ana Pérez');
    expect(fields.nationalId).toBe('1234567890');
    expect(fields.sex).toBe(ProfileSex.femenino);
    expect(fields.birthDate.toISOString().startsWith('1990-01-15')).toBe(true);
  });
});