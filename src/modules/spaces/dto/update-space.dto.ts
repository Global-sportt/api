import { ApiPropertyOptional } from '@nestjs/swagger';
import { SpaceStatus } from '@prisma/client';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  MEDIA_URL_MAX_LENGTH,
  MEDIA_URL_PATTERN,
} from '@/common/media/media-url';

/**
 * All fields are optional but the service requires at least one change. The
 * slug is deliberately immutable: reservations and public links already point
 * to it.
 */
export class UpdateSpaceDto {
  @ApiPropertyOptional({ example: 'Cancha Norte', minLength: 1, maxLength: 80 })
  @IsOptional()
  @IsString()
  @Length(1, 80)
  name?: string;

  @ApiPropertyOptional({ example: 'futbol', minLength: 1, maxLength: 40 })
  @IsOptional()
  @IsString()
  @Length(1, 40)
  sport?: string;

  @ApiPropertyOptional({
    example: '/static/space-covers/futbol.jpg',
    maxLength: MEDIA_URL_MAX_LENGTH,
    nullable: true,
    description:
      'URL o ruta de la imagen de portada de la cancha. Misma regla que las imágenes del perfil de la sede.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MEDIA_URL_MAX_LENGTH)
  @Matches(MEDIA_URL_PATTERN, {
    message:
      'presentationImageUrl debe ser una URL https o un asset empaquetado que empieza por /.',
  })
  presentationImageUrl?: string | null;

  @ApiPropertyOptional({ example: 60, minimum: 15, maximum: 240 })
  @IsOptional()
  @IsInt()
  @Min(15)
  @Max(240)
  slotMinutes?: number;

  @ApiPropertyOptional({ example: 0, minimum: 0, maximum: 120 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(120)
  bufferMinutes?: number;

  @ApiPropertyOptional({
    example: 45000,
    minimum: 1,
    description:
      'Tarifa fija por hora en unidades monetarias de la plataforma. Para COP son pesos enteros: 45000 representa $45.000.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  basePriceMinor?: number;

  @ApiPropertyOptional({ enum: SpaceStatus })
  @IsOptional()
  @IsEnum(SpaceStatus)
  status?: SpaceStatus;
}
