import { UserStatus } from '@prisma/client';
import {
  AdminDirectoryUserDto,
} from '@/modules/auth/dto/admin-directory-user.dto';
import type { PublicUser } from '@/modules/users/users.service';

const user: PublicUser = {
  id: 'u-1',
  email: 'owner@example.com',
  status: UserStatus.active,
  emailVerified: true,
  displayName: 'Dueño',
  firstName: 'Secreto',
  lastName: 'No listar',
  nationalId: '1234567890',
  residenceAddress: 'Oculta',
  residenceCity: 'Bogotá',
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