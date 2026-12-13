import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import {
  isOwnUserAvatarUrl,
  isStoredMediaUrl,
  MEDIA_URL_MAX_LENGTH,
  MEDIA_URL_PATTERN,
  normalizeMediaUrlInput,
} from '@/common/media/media-url';
import { AppLogger } from '@/common/logging/app-logger.service';
import { AppConfigService } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';
import type { UpdateMyProfileDto } from './dto/update-my-profile.dto';
import { parseBirthDate } from './profile-validation';

const profileSelect = {
  displayName: true,
  birthDate: true,
  avatarUrl: true,
  phone: true,
} satisfies Prisma.ProfileSelect;

export interface MyProfileSummary {
  userId: string;
  displayName: string | null;
  birthDate: string | null;
  avatarUrl: string | null;
  phone: string | null;
}

/**
 * Perfil editable por el propio cliente (mtuf): fecha de nacimiento y foto.
 *
 * La foto no se sube aquí: el cliente pide una URL firmada
 * (`POST /me/uploads/avatar`), sube el archivo al almacenamiento y luego
 * guarda la URL. El servicio sólo acepta URLs del dominio configurado.
 */
@Injectable()
export class MyProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: AppLogger,
    private readonly config: AppConfigService,
  ) {}

  async update(
    userId: string,
    dto: UpdateMyProfileDto,
  ): Promise<MyProfileSummary> {
    const data: Prisma.ProfileUpdateInput = {};
    const create: Prisma.ProfileCreateInput = {
      user: { connect: { id: userId } },
    };
    const changedFields: string[] = [];

    if (dto.birthDate !== undefined) {
      const birthDate = parseBirthDate(dto.birthDate);
      data.birthDate = birthDate;
      create.birthDate = birthDate;
      changedFields.push('birthDate');
    }

    if (dto.avatarUrl !== undefined) {
      const avatarUrl = normalizeMediaUrlInput(dto.avatarUrl);
      if (avatarUrl !== null && avatarUrl.length > MEDIA_URL_MAX_LENGTH) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `avatarUrl no puede superar ${MEDIA_URL_MAX_LENGTH} caracteres.`,
          [{ field: 'avatarUrl', constraints: ['maxLength'] }],
        );
      }
      if (avatarUrl !== null && !MEDIA_URL_PATTERN.test(avatarUrl)) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'avatarUrl debe ser una URL https o un asset empaquetado que empieza por /.',
          [{ field: 'avatarUrl', constraints: ['matches'] }],
        );
      }
      if (
        avatarUrl !== null &&
        !isStoredMediaUrl(avatarUrl, this.config.r2Config?.publicBaseUrl)
      ) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'avatarUrl debe ser una URL https del dominio de imágenes configurado.',
          [{ field: 'avatarUrl', constraints: ['isConfiguredDomain'] }],
        );
      }
      if (
        avatarUrl !== null &&
        !isOwnUserAvatarUrl(
          avatarUrl,
          this.config.r2Config?.publicBaseUrl,
          userId,
        )
      ) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'avatarUrl debe ser una foto subida por este usuario.',
          [{ field: 'avatarUrl', constraints: ['isOwnAvatar'] }],
        );
      }
      data.avatarUrl = avatarUrl;
      create.avatarUrl = avatarUrl;
      changedFields.push('avatarUrl');
    }

    if (changedFields.length === 0) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Debes indicar al menos un campo para actualizar.',
      );
    }

    const profile = await this.prisma.profile.upsert({
      where: { userId },
      create,
      update: data,
      select: profileSelect,
    });

    // Sólo nombres de campo: birthDate y la foto son datos personales.
    this.logger.raw.info(
      {
        event: 'profile.updated',
        actorId: userId,
        changedFields,
        decision: 'allow',
      },
      'profile.updated',
    );

    return {
      userId,
      displayName: profile.displayName,
      birthDate: profile.birthDate
        ? profile.birthDate.toISOString().slice(0, 10)
        : null,
      avatarUrl: profile.avatarUrl,
      phone: profile.phone,
    };
  }
}
