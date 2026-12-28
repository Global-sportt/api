import { GroupScope, ProfileSex, UserStatus } from '@prisma/client';
import { SYSTEM_KEY_PLAYER } from '@/common/authz/permissions';
import { DEFAULT_OAUTH_DISPLAY_NAME } from '@/modules/users/profile.constants';
import { UsersService } from '@/modules/users/users.service';
import { LAST_NAME, NATIONAL_ID, PROFILE_DISPLAY_NAME, RESIDENCE_ADDRESS, RESIDENCE_CITY, SHORT_DISPLAY_NAME, USER_EMAIL, USER_EMAIL_UPPERCASE } from './mocks/user-fixtures';


describe('UsersService.toPublicUser', () => {
  const service = new UsersService({} as never);

  it('expone los campos de identidad del perfil', () => {
    const publicUser = service.toPublicUser({
      id: 'u-1',
      email: USER_EMAIL,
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
        displayName: PROFILE_DISPLAY_NAME,
        firstName: SHORT_DISPLAY_NAME,
        lastName: LAST_NAME,
        nationalId: NATIONAL_ID,
        residenceAddress: RESIDENCE_ADDRESS,
        residenceCity: RESIDENCE_CITY,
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
      displayName: PROFILE_DISPLAY_NAME,
      firstName: SHORT_DISPLAY_NAME,
      nationalId: NATIONAL_ID,
      residenceCity: RESIDENCE_CITY,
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
      email: USER_EMAIL,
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
        displayName: PROFILE_DISPLAY_NAME,
        firstName: SHORT_DISPLAY_NAME,
        lastName: LAST_NAME,
        nationalId: NATIONAL_ID,
        residenceAddress: RESIDENCE_ADDRESS,
        residenceCity: RESIDENCE_CITY,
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
      email: USER_EMAIL_UPPERCASE,
      passwordHash: 'hash',
      profile: {
        firstName: SHORT_DISPLAY_NAME,
        lastName: LAST_NAME,
        nationalId: NATIONAL_ID,
        residenceAddress: RESIDENCE_ADDRESS,
        residenceCity: RESIDENCE_CITY,
        residenceCountry: 'CO',
        residenceCityCode: '11001',
        birthDate: new Date('1990-05-20T00:00:00.000Z'),
        sex: ProfileSex.femenino,
      },
    });

    expect(user.id).toBe('u-1');
    expect(tx.user.create.mock.calls[0][0].data.profile.create).toMatchObject({
      residenceCountry: 'CO',
      residenceCity: RESIDENCE_CITY,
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

describe('UsersService.createOAuthUser', () => {
  function build() {
    const tx = {
      user: { create: jest.fn().mockResolvedValue({ id: 'u-1' }) },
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
    return { service: new UsersService(prisma as never), tx };
  }

  it('sin nombre del proveedor usa el nombre neutro y nunca parte del correo', async () => {
    const { service, tx } = build();

    await service.createOAuthUser({
      email: USER_EMAIL,
      provider: 'google',
      providerAccountId: 'google-1',
    });

    const profile = tx.user.create.mock.calls[0][0].data.profile.create;
    expect(profile.displayName).toBe(DEFAULT_OAUTH_DISPLAY_NAME);
    expect(profile.displayName).not.toContain(USER_EMAIL.split('@')[0]);
    expect(tx.userGlobalGroup.create).toHaveBeenCalled();
  });

  it('respeta el nombre que entrega el proveedor', async () => {
    const { service, tx } = build();

    await service.createOAuthUser({
      email: USER_EMAIL,
      displayName: `  ${PROFILE_DISPLAY_NAME}  `,
      provider: 'google',
      providerAccountId: 'google-1',
    });

    expect(
      tx.user.create.mock.calls[0][0].data.profile.create.displayName,
    ).toBe(PROFILE_DISPLAY_NAME);
  });
});