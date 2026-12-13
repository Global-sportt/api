import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { ESTABLISHMENT_SPORT_SLUGS } from '@/modules/establishments/sport-catalog';

/**
 * Bloque de sede del portal (`POST /portal/establishments` y el alta conjunta
 * `POST /portal/owner-onboarding`).
 *
 * El alta de portal pide lo mínimo viable: nombre, slug y llave de
 * transferencias. El resto de datos de contacto es opcional y la zona horaria,
 * la moneda y el deporte tienen valores por defecto. `ownerUserId` no forma
 * parte del contrato: el owner es siempre el actor autenticado.
 */
export class PortalEstablishmentDto {
  @ApiProperty({ example: 'Cancha Norte' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: 'cancha-norte' })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message:
      'El slug solo admite minúsculas, números y guiones simples entre palabras.',
  })
  slug!: string;

  @ApiPropertyOptional({
    example: 'America/Bogota',
    description: 'Zona IANA. Por defecto America/Bogota.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({
    example: 'COP',
    description: 'Código ISO 4217. Por defecto COP.',
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @Length(3, 3)
  currency?: string;

  @ApiProperty({
    description:
      'Llave de transferencias de la sede (4 a 120 caracteres, se recorta).',
    example: 'llave-transferencia-2026',
    minLength: 4,
    maxLength: 120,
  })
  @IsString()
  @IsNotEmpty()
  @Length(4, 120)
  transferKey!: string;

  @ApiPropertyOptional({ example: 'Calle 123 #45-67' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;

  @ApiPropertyOptional({ example: 'Bogotá' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  city?: string;

  @ApiPropertyOptional({ example: '+57 601 555 0101' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  contactPhone?: string;

  @ApiPropertyOptional({
    example: 'contacto@cancha-norte.example',
    description: 'Si se omite se usa el correo del actor autenticado.',
  })
  @IsOptional()
  @IsEmail({}, { message: 'El correo de contacto no es válido.' })
  @MaxLength(254)
  contactEmail?: string;

  @ApiPropertyOptional({
    example: 'futbol',
    enum: ESTABLISHMENT_SPORT_SLUGS,
    description:
      'Deporte principal de la sede. Por defecto futbol; define la cancha inicial.',
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsIn([...ESTABLISHMENT_SPORT_SLUGS], {
    message: `sport debe ser uno de: ${ESTABLISHMENT_SPORT_SLUGS.join(', ')}.`,
  })
  sport?: (typeof ESTABLISHMENT_SPORT_SLUGS)[number];
}
