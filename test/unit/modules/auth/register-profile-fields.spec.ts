import { ProfileSex } from '@prisma/client';
import {
  buildRegisterProfileFields,
} from '@/modules/auth/register-profile-fields';
import { FIRST_NAME, NATIONAL_ID, PADDED_FIRST_NAME, PADDED_SECOND_LAST_NAME, RESIDENCE_ADDRESS, RESIDENCE_CITY, SECOND_LAST_NAME, SHORT_EMAIL } from './mocks/auth-fixtures';


describe('buildRegisterProfileFields', () => {
  it('normaliza y compone el perfil del registro', () => {
    const fields = buildRegisterProfileFields({
      email: SHORT_EMAIL,
      password: 'frase-segura-2026',
      firstName: PADDED_FIRST_NAME,
      lastName: PADDED_SECOND_LAST_NAME,
      nationalId: NATIONAL_ID,
      residenceAddress: RESIDENCE_ADDRESS,
      residenceCity: RESIDENCE_CITY,
      residenceCountry: 'CO',
      residenceCityCode: '11001',
      birthDate: '1990-01-15',
      sex: ProfileSex.femenino,
    });

    expect(fields.firstName).toBe(FIRST_NAME);
    expect(fields.lastName).toBe(SECOND_LAST_NAME);
    expect(fields.displayName).toBe('Ana Pérez');
    expect(fields.nationalId).toBe(NATIONAL_ID);
    expect(fields.sex).toBe(ProfileSex.femenino);
    expect(fields.birthDate.toISOString().startsWith('1990-01-15')).toBe(true);
  });
});