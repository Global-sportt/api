import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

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
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'birthDate debe tener formato YYYY-MM-DD.',
  })
  birthDate?: string;

  @ApiPropertyOptional({
    example: 'https://cdn.example.com/users/<id>/avatar/<uuid>.jpg',
    nullable: true,
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  avatarUrl?: string | null;
}
