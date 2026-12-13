import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  MEDIA_URL_MAX_LENGTH,
  MEDIA_URL_PATTERN,
} from '@/common/media/media-url';

/**
 * Datos de perfil que el propio cliente puede editar.
 *
 * `birthDate` viaja como `YYYY-MM-DD` para no depender de la zona horaria del
 * cliente. `avatarUrl` es la URL que devolvió el almacenamiento configurado
 * (`POST /me/uploads/avatar`); `null` la elimina.
 */
export class UpdateMyProfileDto {
  @ApiPropertyOptional({
    example: '1995-04-23',
    description: 'Fecha de nacimiento en formato YYYY-MM-DD.',
  })
  // `@IsOptional()` también omite `null`, que luego rompía `parseBirthDate`
  // con un 500. Con `ValidateIf` solo se omite `undefined`: `null` se rechaza
  // como 400, igual que una fecha con formato inválido.
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'birthDate debe tener formato YYYY-MM-DD.',
  })
  birthDate?: string;

  @ApiPropertyOptional({
    example: 'https://cdn.example.com/users/<id>/avatar/<uuid>.jpg',
    nullable: true,
    maxLength: MEDIA_URL_MAX_LENGTH,
    description:
      'Foto de perfil. Misma regla que las imágenes del perfil de la sede.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MEDIA_URL_MAX_LENGTH)
  @Matches(MEDIA_URL_PATTERN, {
    message:
      'avatarUrl debe ser una URL https o un asset empaquetado que empieza por /.',
  })
  avatarUrl?: string | null;
}
