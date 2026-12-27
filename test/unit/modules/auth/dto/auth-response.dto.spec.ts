import { ProfileSex, UserStatus } from '@prisma/client';
import type { PublicUser } from '@/modules/users/users.service';
import { UserResponseDto } from '@/modules/auth/dto/auth-response.dto';

const publicUser: PublicUser = {
  id: 'u-1',
  email: 'ana@example.com',
  status: UserStatus.active,
  emailVerified: true,
  displayName: 'Ana García',
  firstName: 'Ana',
  lastName: 'García',
  nationalId: '1234567890',
  residenceAddress: 'Calle 1',
  residenceCity: 'Bogotá',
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