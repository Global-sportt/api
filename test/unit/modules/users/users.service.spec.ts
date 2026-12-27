import { GroupScope, ProfileSex, UserStatus } from '@prisma/client';
import { SYSTEM_KEY_PLAYER } from '@/common/authz/permissions';
import { UsersService } from '@/modules/users/users.service';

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
        residenceCountry: 'CO',
        residenceCityCode: '11001',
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
      residenceCountry: 'CO',
      residenceCityCode: '11001',
      birthDate: '1990-05-20',
      sex: ProfileSex.femenino,
    });
  });
});

describe('UsersService.createLocalUser', () => {
  it('persiste perfil de registro y asigna grupo player', async () => {
    const createdUser = {
      id: 'u-1',
      email: 'ana@example.com',
      status: UserStatus.active,
      emailVerifiedAt: null,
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
        residenceCountry: 'CO',
        residenceCityCode: '11001',
        birthDate: new Date('1990-05-20T00:00:00.000Z'),
        sex: ProfileSex.femenino,
        avatarUrl: null,
        locale: 'es-CO',
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
      },
    };

    const tx = {
      user: { create: jest.fn().mockResolvedValue(createdUser) },
      securityGroup: {
        findFirst: jest.fn().mockResolvedValue({ id: 'group-player' }),
      },
      userGlobalGroup: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx),
      ),
    };

    const service = new UsersService(prisma as never);
    const user = await service.createLocalUser({
      email: 'Ana@Example.com',
      passwordHash: 'hash',
      profile: {
        firstName: 'Ana',
        lastName: 'García',
        nationalId: '1234567890',
        residenceAddress: 'Calle 1',
        residenceCity: 'Bogotá',
        residenceCountry: 'CO',
        residenceCityCode: '11001',
        birthDate: new Date('1990-05-20T00:00:00.000Z'),
        sex: ProfileSex.femenino,
      },
    });

    expect(user.id).toBe('u-1');
    expect(tx.user.create.mock.calls[0][0].data.profile.create).toMatchObject({
      residenceCountry: 'CO',
      residenceCity: 'Bogotá',
      residenceCityCode: '11001',
    });
    expect(tx.securityGroup.findFirst).toHaveBeenCalledWith({
      where: {
        establishmentId: null,
        systemKey: SYSTEM_KEY_PLAYER,
        scope: GroupScope.global,
      },
      select: { id: true },
    });
    expect(tx.userGlobalGroup.create).toHaveBeenCalled();
  });
});