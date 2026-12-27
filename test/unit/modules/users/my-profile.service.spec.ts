import { AppError } from '@/common/errors/app-error';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService, R2Config } from '@/config/app-config.service';
import type { PrismaService } from '@/prisma/prisma.service';
import { MyProfileService } from '@/modules/users/my-profile.service';
import { AVATAR_URL, ESTABLISHMENT_AVATAR_URL, EVIL_AVATAR_URL, FOREIGN_AVATAR_URL, FOREIGN_HTTPS_AVATAR_URL, OTHER_AVATAR_URL, PROFILE_USER_ID, PUBLIC_BASE_URL, SHORT_DISPLAY_NAME } from './mocks/user-fixtures';


const USER_ID = PROFILE_USER_ID;
const STORAGE = {
  publicBaseUrl: PUBLIC_BASE_URL,
} as R2Config;

async function expectAppError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  try {
    await promise;
    throw new Error(`Se esperaba un AppError ${status} ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.getStatus()).toBe(status);
    expect(appError.code).toBe(code);
  }
}

describe('MyProfileService', () => {
  let prisma: {
    profile: { upsert: jest.Mock };
    establishment: { update: jest.Mock };
  };
  let logger: { raw: { info: jest.Mock } };
  let config: { r2Config: R2Config | null };
  let service: MyProfileService;

  beforeEach(() => {
    prisma = {
      profile: { upsert: jest.fn() },
      establishment: { update: jest.fn() },
    };
    logger = { raw: { info: jest.fn() } };
    config = { r2Config: STORAGE };
    service = new MyProfileService(
      prisma as unknown as PrismaService,
      logger as unknown as AppLogger,
      config as unknown as AppConfigService,
    );
  });

  it('guarda fecha de nacimiento y foto del dominio configurado', async () => {
    prisma.profile.upsert.mockResolvedValue({
      displayName: SHORT_DISPLAY_NAME,
      birthDate: new Date('1995-04-23T00:00:00.000Z'),
      avatarUrl: AVATAR_URL,
      phone: null,
    });

    const result = await service.update(USER_ID, {
      birthDate: '1995-04-23',
      avatarUrl: ' https://cdn.example.com/users/11111111-1111-4111-8111-111111111111/avatar/a.jpg ',
    });

    expect(prisma.profile.upsert).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      create: {
        user: { connect: { id: USER_ID } },
        birthDate: new Date('1995-04-23T00:00:00.000Z'),
        avatarUrl: AVATAR_URL,
      },
      update: {
        birthDate: new Date('1995-04-23T00:00:00.000Z'),
        avatarUrl: AVATAR_URL,
      },
      select: {
        displayName: true,
        birthDate: true,
        avatarUrl: true,
        phone: true,
      },
    });
    expect(result.birthDate).toBe('1995-04-23');
    // Sólo nombres de campo: no se registran datos personales.
    expect(logger.raw.info).toHaveBeenCalledWith(
      {
        event: 'profile.updated',
        actorId: USER_ID,
        changedFields: ['birthDate', 'avatarUrl'],
        decision: 'allow',
      },
      'profile.updated',
    );
  });

  it('rechaza una foto fuera del dominio configurado sin tocar la base', async () => {
    await expectAppError(
      service.update(USER_ID, {
        avatarUrl: EVIL_AVATAR_URL,
      }),
      400,
      'VALIDATION_ERROR',
    );

    expect(prisma.profile.upsert).not.toHaveBeenCalled();
  });

  it('permite limpiar la foto con null o cadena vacía', async () => {
    prisma.profile.upsert.mockResolvedValue({
      displayName: null,
      birthDate: null,
      avatarUrl: null,
      phone: null,
    });

    await service.update(USER_ID, { avatarUrl: null });
    expect(prisma.profile.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ update: { avatarUrl: null } }),
    );

    await service.update(USER_ID, { avatarUrl: '   ' });
    expect(prisma.profile.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ update: { avatarUrl: null } }),
    );
  });

  it('rechaza un body vacío y una fecha futura', async () => {
    await expectAppError(
      service.update(USER_ID, {} as never),
      400,
      'VALIDATION_ERROR',
    );

    await expectAppError(
      service.update(USER_ID, { birthDate: '2999-01-01' }),
      400,
      'VALIDATION_ERROR',
    );

    expect(prisma.profile.upsert).not.toHaveBeenCalled();
  });

  it('sólo escribe el perfil del usuario autenticado, nunca la sede del operador', async () => {
    prisma.profile.upsert.mockResolvedValue({
      displayName: SHORT_DISPLAY_NAME,
      birthDate: null,
      avatarUrl: AVATAR_URL,
      phone: null,
    });

    await service.update(USER_ID, {
      avatarUrl: AVATAR_URL,
    });

    expect(prisma.profile.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: USER_ID } }),
    );
    // El userId sale del token: ni la sede ni el perfil de un operador se
    // tocan al guardar la foto del cliente.
    expect(prisma.establishment.update).not.toHaveBeenCalled();
  });

  it('rechaza la foto de avatar de otro usuario del mismo dominio', async () => {
    await expectAppError(
      service.update(USER_ID, {
        avatarUrl:
          OTHER_AVATAR_URL,
      }),
      400,
      'VALIDATION_ERROR',
    );

    expect(prisma.profile.upsert).not.toHaveBeenCalled();
  });

  it('no restringe assets empaquetados ni objetos que no son avatares', async () => {
    prisma.profile.upsert.mockResolvedValue({
      displayName: null,
      birthDate: null,
      avatarUrl: '/static/avatars/default.png',
      phone: null,
    });

    await service.update(USER_ID, {
      avatarUrl: '/static/avatars/default.png',
    });

    await service.update(USER_ID, {
      avatarUrl: ESTABLISHMENT_AVATAR_URL,
    });

    expect(prisma.profile.upsert).toHaveBeenCalledTimes(2);
  });

  it('rechaza una foto con forma inválida o demasiado larga', async () => {
    await expectAppError(
      service.update(USER_ID, { avatarUrl: '//cdn.example.com/a.jpg' }),
      400,
      'VALIDATION_ERROR',
    );

    await expectAppError(
      service.update(USER_ID, {
        avatarUrl: `https://cdn.example.com/${'x'.repeat(500)}.jpg`,
      }),
      400,
      'VALIDATION_ERROR',
    );

    expect(prisma.profile.upsert).not.toHaveBeenCalled();
  });

  it('sin almacenamiento configurado acepta cualquier https pero no http', async () => {
    config.r2Config = null;
    prisma.profile.upsert.mockResolvedValue({
      displayName: null,
      birthDate: null,
      avatarUrl: FOREIGN_HTTPS_AVATAR_URL,
      phone: null,
    });

    await service.update(USER_ID, {
      avatarUrl: FOREIGN_HTTPS_AVATAR_URL,
    });

    await expectAppError(
      service.update(USER_ID, { avatarUrl: FOREIGN_AVATAR_URL }),
      400,
      'VALIDATION_ERROR',
    );
  });
});
