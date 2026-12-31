import { Inject, Injectable } from '@nestjs/common';
import { MembershipStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  AUTHZ_PERMISSION_RESOLVER,
  type PermissionResolver,
} from '@/common/authz/authorization.types';
import { SYSTEM_KEY_OWNER } from '@/common/authz/permissions';
import { AppError } from '@/common/errors/app-error';
import { buildPublicMediaUrl } from '@/common/media/media-url';
import { AppLogger } from '@/common/logging/app-logger.service';
import { AppConfigService, type R2Config } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';
import type {
  PresignAvatarUploadDto,
  PresignImageUploadDto,
  PresignMarketingBannerDto,
} from './dto/presign-upload.dto';
import { presignR2Request } from './r2-presign';
import {
  IMAGE_EXTENSIONS,
  MARKETING_BANNER_CONTENT_TYPES,
  MARKETING_BANNER_CONTENT_TYPE_MESSAGE,
  MARKETING_BANNER_MAX_BYTES,
} from './uploads.constants';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface UploadTicket {
  uploadUrl: string;
  method: 'PUT';
  /**
   * Cabeceras que el cliente debe reenviar. `Content-Length` no aparece aquí a
   * propósito: va firmado con `sizeBytes`, pero es una cabecera prohibida en
   * JavaScript y la pone el navegador al enviar el archivo. El cuerpo debe
   * pesar exactamente `sizeBytes`; cualquier otro tamaño invalida la firma.
   */
  headers: Record<string, string>;
  key: string;
  publicUrl: string;
  expiresAt: string;
  maxBytes: number;
  /** Tamaño exacto con el que se firmó la URL. */
  sizeBytes: number;
}

interface ImageRequest {
  contentType: string;
  extension: string;
  sizeBytes: number;
}

/**
 * URLs de carga firmadas para imágenes.
 *
 * La API firma en local (SigV4): no crea buckets, no habla con R2 y nunca
 * devuelve la access key ni el secreto. La clave del objeto la decide el
 * servidor y siempre queda acotada a la sede (o al propio usuario), así que un
 * dueño no puede escribir fuera de su espacio aunque conozca la ruta.
 */
@Injectable()
export class UploadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: AppLogger,
    @Inject(AUTHZ_PERMISSION_RESOLVER)
    private readonly permissions: PermissionResolver,
    private readonly config: AppConfigService,
  ) {}

  /**
   * URL de carga para la foto de una sede o de una de sus canchas.
   * Sólo el dueño de esa sede (o un administrador de plataforma) puede pedirla.
   */
  async presignEstablishmentImage(
    actorId: string,
    establishmentId: string,
    dto: PresignImageUploadDto,
  ): Promise<UploadTicket> {
    const storage = this.requireStorage();
    const image = assertImageRequest(dto, storage);
    assertUuid(establishmentId, 'establishmentId');

    await this.assertOwnerOrPlatformAdmin(actorId, establishmentId);

    let key: string;
    if (dto.kind === 'space') {
      if (!dto.spaceId) {
        throw validationError(
          'spaceId',
          'spaceId es obligatorio cuando kind = space.',
        );
      }

      assertUuid(dto.spaceId, 'spaceId');
      const space = await this.prisma.space.findFirst({
        where: { id: dto.spaceId, establishmentId },
        select: { id: true },
      });

      if (!space) {
        throw new AppError(
          404,
          'SPACE_NOT_FOUND',
          'La cancha no existe en este establecimiento.',
        );
      }

      key = `establishments/${establishmentId}/spaces/${dto.spaceId}/${randomUUID()}.${image.extension}`;
    } else {
      key = `establishments/${establishmentId}/profile/${randomUUID()}.${image.extension}`;
    }

    return this.issueTicket(storage, actorId, key, image, {
      establishmentId,
      kind: dto.kind,
      spaceId: dto.kind === 'space' ? dto.spaceId : null,
      sizeBytes: dto.sizeBytes,
    });
  }

  /** Foto de perfil del usuario autenticado: siempre dentro de `users/<id>/`. */
  async presignAvatar(
    actorId: string,
    dto: PresignAvatarUploadDto,
  ): Promise<UploadTicket> {
    const storage = this.requireStorage();
    const image = assertImageRequest(dto, storage);
    assertUuid(actorId, 'userId');

    const key = `users/${actorId}/avatar/${randomUUID()}.${image.extension}`;

    return this.issueTicket(storage, actorId, key, image, {
      kind: 'avatar',
      sizeBytes: dto.sizeBytes,
    });
  }

  /**
   * Banner de una campaña de Marketing. La key queda siempre dentro de
   * `marketing/banners/`; el permiso lo exige el controlador que la publica.
   */
  async presignMarketingBanner(
    actorId: string,
    dto: PresignMarketingBannerDto,
  ): Promise<UploadTicket> {
    const storage = this.requireStorage();
    const image = assertImageRequest(dto, storage);
    assertUuid(actorId, 'userId');

    // El banner es la cabecera de imagen de la plantilla de WhatsApp: solo
    // JPEG o PNG (WebP no está garantizado) y sin superar el límite de 5 MB,
    // aunque el almacenamiento admita más.
    if (
      !(MARKETING_BANNER_CONTENT_TYPES as readonly string[]).includes(
        image.contentType,
      )
    ) {
      throw new AppError(400, 'VALIDATION_ERROR', MARKETING_BANNER_CONTENT_TYPE_MESSAGE, [
        { field: 'contentType', constraints: ['isIn'] },
      ]);
    }
    const maxBytes = Math.min(storage.maxImageBytes, MARKETING_BANNER_MAX_BYTES);
    if (image.sizeBytes > maxBytes) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `sizeBytes debe estar entre 1 y ${maxBytes} para el banner de Marketing.`,
        [{ field: 'sizeBytes', constraints: ['max'] }],
      );
    }

    const key = `marketing/banners/${randomUUID()}.${image.extension}`;

    return this.issueTicket(
      storage,
      actorId,
      key,
      image,
      { kind: 'marketing-banner', sizeBytes: image.sizeBytes },
      maxBytes,
    );
  }

  private requireStorage(): R2Config {
    const storage = this.config.r2Config;
    if (!storage) {
      throw new AppError(
        503,
        'UPLOADS_NOT_CONFIGURED',
        'La carga de imágenes no está configurada.',
      );
    }

    return storage;
  }

  private async assertOwnerOrPlatformAdmin(
    actorId: string,
    establishmentId: string,
  ): Promise<void> {
    const principal = await this.permissions.resolve(actorId, establishmentId);
    if (principal.isPlatformAdmin) return;

    const membership = await this.prisma.membership.findUnique({
      where: {
        userId_establishmentId: { userId: actorId, establishmentId },
      },
      select: {
        status: true,
        groups: {
          select: { group: { select: { systemKey: true } } },
        },
      },
    });

    const isActiveOwner =
      membership?.status === MembershipStatus.active &&
      membership.groups.some(
        (assignment) => assignment.group.systemKey === SYSTEM_KEY_OWNER,
      );

    if (!isActiveOwner) {
      throw new AppError(
        403,
        'PERMISSION_DENIED',
        'Solo el dueño de la sede o un administrador de plataforma puede subir imágenes.',
      );
    }
  }

  private issueTicket(
    storage: R2Config,
    actorId: string,
    key: string,
    image: ImageRequest,
    audit: Record<string, unknown>,
    maxBytes: number = storage.maxImageBytes,
  ): UploadTicket {
    const presigned = presignR2Request({
      endpoint: storage.endpoint,
      bucket: storage.bucket,
      objectKey: key,
      accessKeyId: storage.accessKeyId,
      secretAccessKey: storage.secretAccessKey,
      expiresInSeconds: storage.uploadTtlSeconds,
      // `content-length` va firmado con el tamaño declarado y validado: R2
      // rechaza la subida si el cuerpo no coincide, así que nadie puede
      // exceder `R2_MAX_IMAGE_BYTES` con una URL firmada de un archivo menor.
      // No se devuelve al cliente: el navegador la calcula y JS no puede
      // fijarla (cabecera prohibida por la especificación Fetch).
      headers: {
        'content-type': image.contentType,
        'content-length': String(image.sizeBytes),
      },
    });

    const ticket: UploadTicket = {
      uploadUrl: presigned.url,
      method: 'PUT',
      headers: clientUploadHeaders(presigned.headers),
      key,
      publicUrl: buildPublicMediaUrl(storage.publicBaseUrl, key),
      expiresAt: presigned.expiresAt.toISOString(),
      maxBytes,
      sizeBytes: image.sizeBytes,
    };

    this.audit('media.upload_presigned', {
      actorId,
      key,
      contentType: image.contentType,
      expiresAt: ticket.expiresAt,
      ...audit,
    });

    return ticket;
  }

  private audit(event: string, fields: Record<string, unknown>): void {
    this.logger.raw.info(
      { event, ...fields, decision: 'allow' },
      event,
    );
  }
}

/** Valida tipo y tamaño declarados. La extensión siempre sale del tipo. */
function assertImageRequest(
  dto: { contentType: string; sizeBytes: number },
  storage: R2Config,
): ImageRequest {
  const contentType = (dto.contentType ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const extension = IMAGE_EXTENSIONS[contentType];

  if (!extension || !storage.allowedContentTypes.includes(contentType)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `contentType debe ser uno de: ${storage.allowedContentTypes.join(', ')}.`,
      [{ field: 'contentType', constraints: ['isIn'] }],
    );
  }

  if (
    !Number.isInteger(dto.sizeBytes) ||
    dto.sizeBytes < 1 ||
    dto.sizeBytes > storage.maxImageBytes
  ) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `sizeBytes debe estar entre 1 y ${storage.maxImageBytes}.`,
      [{ field: 'sizeBytes', constraints: ['max'] }],
    );
  }

  return { contentType, extension, sizeBytes: dto.sizeBytes };
}

/**
 * Cabeceras que el navegador debe reenviar. `Content-Length` sigue firmada pero
 * se omite de la respuesta: es una cabecera prohibida para `fetch`/XHR y el
 * navegador la deriva del cuerpo. Un `fetch` que copiara el ticket tal cual
 * tampoco podría enviarla, así que publicarla solo induce a error.
 */
function clientUploadHeaders(
  headers: Record<string, string>,
): Record<string, string> {
  const client: Record<string, string> = {};

  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === 'content-length') continue;
    client[name] = value;
  }

  return client;
}

function assertUuid(value: string, field: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw validationError(field, `${field} debe ser un UUID.`);
  }
}

function validationError(field: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field, constraints: [message] },
  ]);
}
