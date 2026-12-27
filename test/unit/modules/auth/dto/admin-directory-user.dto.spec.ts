import { UserStatus } from '@prisma/client';
import {
  AdminDirectoryUserDto,
} from '@/modules/auth/dto/admin-directory-user.dto';
import type { PublicUser } from '@/modules/users/users.service';
import { HIDDEN_FIRST_NAME, HIDDEN_LAST_NAME, NATIONAL_ID, OWNER_DISPLAY_NAME, OWNER_EMAIL, RESIDENCE_CITY } from '../mocks/auth-fixtures';


const user: PublicUser = {
  id: 'u-1',
  email: OWNER_EMAIL,
  status: UserStatus.active,
  emailVerified: true,
  displayName: OWNER_DISPLAY_NAME,
  firstName: HIDDEN_FIRST_NAME,
  lastName: HIDDEN_LAST_NAME,
  nationalId: NATIONAL_ID,
  residenceAddress: 'Oculta',
  residenceCity: RESIDENCE_CITY,
  residenceCountry: 'CO',
  residenceCityCode: '11001',
  birthDate: '1990-01-01',
  sex: 'masculino',
  avatarUrl: null,
  locale: 'es-CO',
  createdAt: '2026-01-01T00:00:00.000Z',
};

describe('AdminDirectoryUserDto', () => {
  it('omite campos de identidad en el directorio admin', () => {
    const dto = AdminDirectoryUserDto.from(user);

    expect(dto).toEqual({
      id: user.id,
      email: user.email,
      status: user.status,
      emailVerified: true,
      displayName: user.displayName,
      avatarUrl: null,
      locale: user.locale,
      createdAt: user.createdAt,
    });
    expect(dto).not.toHaveProperty('nationalId');
    expect(dto).not.toHaveProperty('firstName');
  });
});