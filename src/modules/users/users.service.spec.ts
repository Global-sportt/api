import { ProfileSex, UserStatus } from '@prisma/client';
import { UsersService } from './users.service';

describe('UsersService.toPublicUser', () => {
  const service = new UsersService({} as never);

  it('expone los campos de identidad del perfil', () => {
    const publicUser = service.toPublicUser({
      id: 'u-1',
      email: 'ana@example.com',
      status: UserStatus.active,
      emailVerifiedAt: new Date('2026-01-01'),
      lastLoginAt: null,
      passwordHash: 'hash',
      createdAt: new Date('2026-01-01T12:00:00.000Z'),
      updatedAt: new Date('2026-01-01T12:00:00.000Z'),
      profile: {
        id: 'p-1',
        userId: 'u-1',
        phone: null,
        displayName: 'Ana García',
        firstName: 'Ana',
        lastName: 'García',
        nationalId: '1234567890',
        residenceAddress: 'Calle 1',
        residenceCity: 'Bogotá',
        birthDate: new Date('1990-05-20T00:00:00.000Z'),
        sex: ProfileSex.femenino,
        avatarUrl: null,
        locale: 'es-CO',
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
      },
    });

    expect(publicUser).toMatchObject({
      emailVerified: true,
      displayName: 'Ana García',
      firstName: 'Ana',
      nationalId: '1234567890',
      residenceCity: 'Bogotá',
      birthDate: '1990-05-20',
      sex: ProfileSex.femenino,
    });
  });
});