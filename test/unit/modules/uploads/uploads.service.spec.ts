import { MembershipStatus } from '@prisma/client';
import {
  SYSTEM_KEY_OWNER,
  SYSTEM_KEY_STAFF,
} from '@/common/authz/permissions';
import { AppError } from '@/common/errors/app-error';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService, R2Config } from '@/config/app-config.service';
import type { PrismaService } from '@/prisma/prisma.service';
import { UploadsService } from '@/modules/uploads/uploads.service';
import { ESTABLISHMENT_ID, OTHER_ESTABLISHMENT_ID, OTHER_OWNER_ID, OWNER_ID, PUBLIC_BASE_URL, R2_ENDPOINT, SPACE_ID } from './mocks/upload-fixtures';


const STORAGE: R2Config = {
  endpoint: R2_ENDPOINT,
  bucket: 'reservas-media',
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'secreto-de-prueba',
  publicBaseUrl: PUBLIC_BASE_URL,
  uploadTtlSeconds: 300,
  maxImageBytes: 1024,
  allowedContentTypes: ['image/jpeg', 'image/png', 'image/webp'],
};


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

function membership(
  systemKey: string,
  status: MembershipStatus = MembershipStatus.active,
) {
  return { status, groups: [{ group: { systemKey } }] };
}

describe('UploadsService', () => {
  let prisma: {
    membership: { findUnique: jest.Mock };
    space: { findFirst: jest.Mock };
    profile: { update: jest.Mock; upsert: jest.Mock };
    establishment: { update: jest.Mock };
  };
  let logger: { raw: { info: jest.Mock } };
  let permissions: { resolve: jest.Mock };
  let config: { r2Config: R2Config | null };
  let service: UploadsService;

  beforeEach(() => {
    prisma = {
      membership: { findUnique: jest.fn() },
      space: { findFirst: jest.fn() },
      profile: { update: jest.fn(), upsert: jest.fn() },
      establishment: { update: jest.fn() },
    };
    logger = { raw: { info: jest.fn() } };
    permissions = { resolve: jest.fn().mockResolvedValue({ isPlatformAdmin: false }) };
    config = { r2Config: STORAGE };
    service = new UploadsService(
      prisma as unknown as PrismaService,
      logger as unknown as AppLogger,
      permissions as never,
      config as unknown as AppConfigService,
    );
  });

  describe('imagen de sede', () => {
    it('firma una URL acotada a la sede para el dueño activo', async () => {
      prisma.membership.findUnique.mockResolvedValue(
        membership(SYSTEM_KEY_OWNER),
      );

      const ticket = await service.presignEstablishmentImage(
        OWNER_ID,
        ESTABLISHMENT_ID,
        { kind: 'establishment', contentType: 'image/jpeg', sizeBytes: 512 },
      );

      expect(prisma.membership.findUnique).toHaveBeenCalledWith({
        where: {
          userId_establishmentId: {
            userId: OWNER_ID,
            establishmentId: ESTABLISHMENT_ID,
          },
        },
        select: {
          status: true,
          groups: { select: { group: { select: { systemKey: true } } } },
        },
      });
      expect(ticket.method).toBe('PUT');
      expect(ticket.key).toMatch(
        new RegExp(
          `^establishments/${ESTABLISHMENT_ID}/profile/[0-9a-f-]{36}\\.jpg$`,
        ),
      );
      expect(ticket.uploadUrl.startsWith(`${STORAGE.endpoint}/`)).toBe(true);
      expect(ticket.uploadUrl).not.toContain(STORAGE.secretAccessKey);
      expect(ticket.headers).toEqual({
        'Content-Type': 'image/jpeg',
      });
      expect(ticket.publicUrl).toBe(
        `${STORAGE.publicBaseUrl}/${ticket.key}`,
      );
      expect(ticket.maxBytes).toBe(STORAGE.maxImageBytes);
      const ttlMs = new Date(ticket.expiresAt).getTime() - Date.now();
      expect(ttlMs).toBeGreaterThan(STORAGE.uploadTtlSeconds * 1000 - 5_000);
      expect(ttlMs).toBeLessThanOrEqual(STORAGE.uploadTtlSeconds * 1000);
      expect(logger.raw.info).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'media.upload_presigned',
          actorId: OWNER_ID,
          establishmentId: ESTABLISHMENT_ID,
        }),
        'media.upload_presigned',
      );
    });

    it('firma el content-length declarado sin exigírselo al navegador', async () => {
      prisma.membership.findUnique.mockResolvedValue(
        membership(SYSTEM_KEY_OWNER),
      );

      const ticket = await service.presignEstablishmentImage(
        OWNER_ID,
        ESTABLISHMENT_ID,
        { kind: 'establishment', contentType: 'image/jpeg', sizeBytes: 1024 },
      );

      const signedHeaders = new URL(ticket.uploadUrl).searchParams
        .get('X-Amz-SignedHeaders')
        ?.split(';');

      // La firma cubre el tamaño real: R2 rechaza un cuerpo de otro tamaño.
      expect(signedHeaders).toEqual(
        expect.arrayContaining(['content-length', 'content-type', 'host']),
      );
      expect(ticket.sizeBytes).toBe(1024);
      // El ticket no pide a JS una cabecera prohibida: la pone el navegador.
      expect(ticket.headers).not.toHaveProperty('Content-Length');
      expect(Object.keys(ticket.headers)).toEqual(['Content-Type']);
    });

    it('firma tamaños distintos de forma distinta', async () => {
      prisma.membership.findUnique.mockResolvedValue(
        membership(SYSTEM_KEY_OWNER),
      );

      const small = await service.presignEstablishmentImage(
        OWNER_ID,
        ESTABLISHMENT_ID,
        { kind: 'establishment', contentType: 'image/jpeg', sizeBytes: 512 },
      );
      const large = await service.presignEstablishmentImage(
        OWNER_ID,
        ESTABLISHMENT_ID,
        { kind: 'establishment', contentType: 'image/jpeg', sizeBytes: 1024 },
      );

      const signature = (url: string) =>
        new URL(url).searchParams.get('X-Amz-Signature');
      expect(signature(small.uploadUrl)).not.toBe(signature(large.uploadUrl));
    });

    it('permite al administrador de plataforma sin membresía en la sede', async () => {
      permissions.resolve.mockResolvedValue({ isPlatformAdmin: true });

      await service.presignEstablishmentImage(OTHER_OWNER_ID, ESTABLISHMENT_ID, {
        kind: 'establishment',
        contentType: 'image/png',
        sizeBytes: 256,
      });

      expect(prisma.membership.findUnique).not.toHaveBeenCalled();
    });

    it('niega al dueño de otra sede sin consultar membresías ajenas', async () => {
      // El actor es dueño sólo de OTHER_ESTABLISHMENT_ID: la consulta se hace
      // contra la sede pedida y no hereda el rol de la otra.
      prisma.membership.findUnique.mockImplementation(
        ({ where }: { where: { userId_establishmentId: { establishmentId: string } } }) =>
          where.userId_establishmentId.establishmentId ===
          OTHER_ESTABLISHMENT_ID
            ? membership(SYSTEM_KEY_OWNER)
            : null,
      );

      await expectAppError(
        service.presignEstablishmentImage(OTHER_OWNER_ID, ESTABLISHMENT_ID, {
          kind: 'establishment',
          contentType: 'image/jpeg',
          sizeBytes: 512,
        }),
        403,
        'PERMISSION_DENIED',
      );

      expect(prisma.membership.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId_establishmentId: {
              userId: OTHER_OWNER_ID,
              establishmentId: ESTABLISHMENT_ID,
            },
          },
        }),
      );
    });

    it('niega al staff y a membresías removidas de la misma sede', async () => {
      prisma.membership.findUnique.mockResolvedValue(
        membership(SYSTEM_KEY_STAFF),
      );

      await expectAppError(
        service.presignEstablishmentImage(OWNER_ID, ESTABLISHMENT_ID, {
          kind: 'establishment',
          contentType: 'image/jpeg',
          sizeBytes: 512,
        }),
        403,
        'PERMISSION_DENIED',
      );

      prisma.membership.findUnique.mockResolvedValue(
        membership(SYSTEM_KEY_OWNER, MembershipStatus.removed),
      );

      await expectAppError(
        service.presignEstablishmentImage(OWNER_ID, ESTABLISHMENT_ID, {
          kind: 'establishment',
          contentType: 'image/jpeg',
          sizeBytes: 512,
        }),
        403,
        'PERMISSION_DENIED',
      );
    });

    it('responde 404 si la cancha no pertenece a la sede', async () => {
      prisma.membership.findUnique.mockResolvedValue(
        membership(SYSTEM_KEY_OWNER),
      );
      prisma.space.findFirst.mockResolvedValue(null);

      await expectAppError(
        service.presignEstablishmentImage(OWNER_ID, ESTABLISHMENT_ID, {
          kind: 'space',
          spaceId: SPACE_ID,
          contentType: 'image/jpeg',
          sizeBytes: 512,
        }),
        404,
        'SPACE_NOT_FOUND',
      );

      expect(prisma.space.findFirst).toHaveBeenCalledWith({
        where: { id: SPACE_ID, establishmentId: ESTABLISHMENT_ID },
        select: { id: true },
      });
    });

    it('acota la key de la cancha a la sede y exige spaceId', async () => {
      prisma.membership.findUnique.mockResolvedValue(
        membership(SYSTEM_KEY_OWNER),
      );
      prisma.space.findFirst.mockResolvedValue({ id: SPACE_ID });

      const ticket = await service.presignEstablishmentImage(
        OWNER_ID,
        ESTABLISHMENT_ID,
        {
          kind: 'space',
          spaceId: SPACE_ID,
          contentType: 'image/webp',
          sizeBytes: 512,
        },
      );

      expect(ticket.key).toMatch(
        new RegExp(
          `^establishments/${ESTABLISHMENT_ID}/spaces/${SPACE_ID}/[0-9a-f-]{36}\\.webp$`,
        ),
      );

      await expectAppError(
        service.presignEstablishmentImage(OWNER_ID, ESTABLISHMENT_ID, {
          kind: 'space',
          contentType: 'image/webp',
          sizeBytes: 512,
        }),
        400,
        'VALIDATION_ERROR',
      );
    });
  });

  describe('validación de tipo y tamaño', () => {
    beforeEach(() => {
      prisma.membership.findUnique.mockResolvedValue(
        membership(SYSTEM_KEY_OWNER),
      );
    });

    it('rechaza tipos fuera de la lista y normaliza el charset', async () => {
      await expectAppError(
        service.presignEstablishmentImage(OWNER_ID, ESTABLISHMENT_ID, {
          kind: 'establishment',
          contentType: 'image/svg+xml',
          sizeBytes: 512,
        }),
        400,
        'VALIDATION_ERROR',
      );

      const ticket = await service.presignEstablishmentImage(
        OWNER_ID,
        ESTABLISHMENT_ID,
        {
          kind: 'establishment',
          contentType: 'IMAGE/JPEG; charset=binary',
          sizeBytes: 512,
        },
      );
      expect(ticket.key.endsWith('.jpg')).toBe(true);
      expect(ticket.headers).toEqual({
        'Content-Type': 'image/jpeg',
      });
    });

    it('rechaza tamaños no enteros, cero o mayores al máximo', async () => {
      for (const sizeBytes of [0, -1, 1.5, STORAGE.maxImageBytes + 1]) {
        await expectAppError(
          service.presignEstablishmentImage(OWNER_ID, ESTABLISHMENT_ID, {
            kind: 'establishment',
            contentType: 'image/jpeg',
            sizeBytes,
          }),
          400,
          'VALIDATION_ERROR',
        );
      }
    });

    it('rechaza un id de sede que no es UUID antes de consultar membresías', async () => {
      await expectAppError(
        service.presignEstablishmentImage(OWNER_ID, '../otra-sede', {
          kind: 'establishment',
          contentType: 'image/jpeg',
          sizeBytes: 512,
        }),
        400,
        'VALIDATION_ERROR',
      );

      expect(prisma.membership.findUnique).not.toHaveBeenCalled();
    });
  });

  it('responde 503 cuando el almacenamiento no está configurado', async () => {
    config.r2Config = null;

    await expectAppError(
      service.presignEstablishmentImage(OWNER_ID, ESTABLISHMENT_ID, {
        kind: 'establishment',
        contentType: 'image/jpeg',
        sizeBytes: 512,
      }),
      503,
      'UPLOADS_NOT_CONFIGURED',
    );
    expect(prisma.membership.findUnique).not.toHaveBeenCalled();
  });

  it('la foto de perfil queda siempre bajo users/<userId>/avatar', async () => {
    const ticket = await service.presignAvatar(OWNER_ID, {
      contentType: 'image/png',
      sizeBytes: 128,
    });

    expect(ticket.key).toMatch(
      new RegExp(`^users/${OWNER_ID}/avatar/[0-9a-f-]{36}\\.png$`),
    );
    expect(prisma.membership.findUnique).not.toHaveBeenCalled();
    expect(prisma.space.findFirst).not.toHaveBeenCalled();
  });

  it('la foto del cliente en el portal no escribe el perfil del operador ni la sede', async () => {
    // El cliente sube su avatar con su propio token: la key queda acotada a su
    // usuario y el servicio no toca la membresía ni la sede del operador.
    const ticket = await service.presignAvatar(OTHER_OWNER_ID, {
      contentType: 'image/jpeg',
      sizeBytes: 256,
    });

    expect(ticket.key).toMatch(
      new RegExp(`^users/${OTHER_OWNER_ID}/avatar/[0-9a-f-]{36}\\.jpg$`),
    );
    expect(prisma.membership.findUnique).not.toHaveBeenCalled();
    expect(prisma.space.findFirst).not.toHaveBeenCalled();
    expect(prisma.profile.update).not.toHaveBeenCalled();
    expect(prisma.profile.upsert).not.toHaveBeenCalled();
    expect(prisma.establishment.update).not.toHaveBeenCalled();
  });

  it('la imagen de sede se acota a la sede y no escribe perfiles', async () => {
    prisma.membership.findUnique.mockResolvedValue(membership(SYSTEM_KEY_OWNER));

    const ticket = await service.presignEstablishmentImage(
      OWNER_ID,
      ESTABLISHMENT_ID,
      { contentType: 'image/png', sizeBytes: 256, kind: 'establishment' },
    );

    expect(ticket.key).toMatch(
      new RegExp(`^establishments/${ESTABLISHMENT_ID}/profile/[0-9a-f-]{36}\\.png$`),
    );
    // Firmar la carga no persiste la foto: el perfil se edita en PATCH
    // /establishments/:id, nunca como efecto de subir un archivo.
    expect(prisma.profile.update).not.toHaveBeenCalled();
    expect(prisma.profile.upsert).not.toHaveBeenCalled();
    expect(prisma.establishment.update).not.toHaveBeenCalled();
  });

  describe('banner de Marketing', () => {
    beforeEach(() => {
      // El almacenamiento admite más que el límite de imagen de WhatsApp.
      config.r2Config = { ...STORAGE, maxImageBytes: 10_000_000 };
    });

    it('acota el banner a 5 000 000 bytes y firma con ese tope', async () => {
      const ticket = await service.presignMarketingBanner(OWNER_ID, {
        contentType: 'image/jpeg',
        sizeBytes: 5_000_000,
      });

      expect(ticket.key).toMatch(
        /^marketing\/banners\/[0-9a-f-]{36}\.jpg$/,
      );
      expect(ticket.maxBytes).toBe(5_000_000);
    });

    it('rechaza un banner que supera el límite de WhatsApp', async () => {
      await expectAppError(
        service.presignMarketingBanner(OWNER_ID, {
          contentType: 'image/jpeg',
          sizeBytes: 5_000_001,
        }),
        400,
        'VALIDATION_ERROR',
      );
      expect(logger.raw.info).not.toHaveBeenCalled();
    });

    it('rechaza WebP para el banner aunque el almacenamiento lo admita', async () => {
      await expectAppError(
        service.presignMarketingBanner(OWNER_ID, {
          contentType: 'image/webp',
          sizeBytes: 1024,
        }),
        400,
        'VALIDATION_ERROR',
      );
      expect(logger.raw.info).not.toHaveBeenCalled();
    });

    it('acepta PNG para el banner', async () => {
      const ticket = await service.presignMarketingBanner(OWNER_ID, {
        contentType: 'image/png',
        sizeBytes: 2048,
      });

      expect(ticket.key).toMatch(/^marketing\/banners\/[0-9a-f-]{36}\.png$/);
      expect(ticket.headers).toEqual({ 'Content-Type': 'image/png' });
    });
  });
});
