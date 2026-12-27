import { ProfileSex, UserStatus } from '@prisma/client';
import type { PublicUser } from '@/modules/users/users.service';
import { UserResponseDto } from '@/modules/auth/dto/auth-response.dto';
import { DISPLAY_NAME, FIRST_NAME, LAST_NAME, NATIONAL_ID, RESIDENCE_ADDRESS, RESIDENCE_CITY, USER_EMAIL } from '../mocks/auth-fixtures';


const publicUser: PublicUser = {
  id: 'u-1',
  email: USER_EMAIL,
  status: UserStatus.active,
  emailVerified: true,
  displayName: DISPLAY_NAME,
  firstName: FIRST_NAME,
  lastName: LAST_NAME,
  nationalId: NATIONAL_ID,
  residenceAddress: RESIDENCE_ADDRESS,
  residenceCity: RESIDENCE_CITY,
  residenceCountry: 'CO',
  residenceCityCode: '11001',
  birthDate: '1990-05-20',
  sex: ProfileSex.femenino,
  avatarUrl: null,
  locale: 'es-CO',
  createdAt: '2026-01-01T00:00:00.000Z',
};

describe('UserResponseDto', () => {
  it('mapea el perfil completo para /auth/me', () => {
    expect(UserResponseDto.from(publicUser)).toEqual(publicUser);
  });
});