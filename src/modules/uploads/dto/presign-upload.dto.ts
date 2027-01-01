import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import {
  MARKETING_BANNER_CONTENT_TYPES,
  MARKETING_BANNER_CONTENT_TYPE_MESSAGE,
  MARKETING_BANNER_MAX_BYTES,
  TENANT_UPLOAD_KINDS,
  type TenantUploadKind,
} from '../uploads.constants';

const MAX_DECLARED_BYTES = 20 * 1024 * 1024;

/** Petición de URL firmada para una imagen de la sede o de una cancha. */
export class PresignImageUploadDto {
  @ApiProperty({
    enum: TENANT_UPLOAD_KINDS,
    description:
      'establishment = foto de la sede; space = foto de una cancha de la sede.',
  })
  @IsIn(TENANT_UPLOAD_KINDS)
  kind!: TenantUploadKind;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Obligatorio cuando kind = space.',
  })
  @IsOptional()
  @IsUUID()
  spaceId?: string;

  @ApiProperty({ example: 'image/jpeg', maxLength: 100 })
  @IsString()
  @MaxLength(100)
  contentType!: string;

  @ApiProperty({ example: 1048576, maximum: MAX_DECLARED_BYTES })
  @IsInt()
  @Min(1)
  @Max(MAX_DECLARED_BYTES)
  sizeBytes!: number;
}

/** Petición de URL firmada para la foto de perfil del cliente autenticado. */
export class PresignAvatarUploadDto {
  @ApiProperty({ example: 'image/png', maxLength: 100 })
  @IsString()
  @MaxLength(100)
  contentType!: string;

  @ApiProperty({ example: 524288, maximum: MAX_DECLARED_BYTES })
  @IsInt()
  @Min(1)
  @Max(MAX_DECLARED_BYTES)
  sizeBytes!: number;
}

/** Petición de URL firmada para el banner de una campaña de Marketing. */
export class PresignMarketingBannerDto {
  @ApiProperty({
    example: 'image/jpeg',
    enum: MARKETING_BANNER_CONTENT_TYPES,
    description: 'Solo JPEG o PNG: WebP no está admitido en el banner.',
    maxLength: 100,
  })
  @IsString()
  @MaxLength(100)
  @IsIn(MARKETING_BANNER_CONTENT_TYPES, {
    message: MARKETING_BANNER_CONTENT_TYPE_MESSAGE,
  })
  contentType!: string;

  @ApiProperty({ example: 1048576, maximum: MARKETING_BANNER_MAX_BYTES })
  @IsInt()
  @Min(1)
  @Max(MARKETING_BANNER_MAX_BYTES)
  sizeBytes!: number;
}
