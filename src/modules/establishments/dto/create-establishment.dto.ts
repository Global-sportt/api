import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { ESTABLISHMENT_SPORT_SLUGS } from '../sport-catalog';

export class CreateEstablishmentDto {
  @ApiProperty({ example: 'Cancha Norte' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: 'cancha-norte' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message:
      'El slug solo admite minúsculas, números y guiones simples entre palabras.',
  })
  slug!: string;

  @ApiProperty({ example: 'Calle 123 #45-67' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  address!: string;

  @ApiProperty({ example: 'Bogotá' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  city!: string;

  @ApiProperty({ example: 'contacto@cancha-norte.example' })
  @IsEmail()
  @MaxLength(254)
  contactEmail!: string;

  @ApiProperty({ example: '+57 601 555 0101' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  contactPhone!: string;

  @ApiProperty({
    example: 'futbol',
    enum: ESTABLISHMENT_SPORT_SLUGS,
    description:
      'Deporte principal de la sede; define la imagen de la cancha inicial.',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsIn([...ESTABLISHMENT_SPORT_SLUGS], {
    message: `sport debe ser uno de: ${ESTABLISHMENT_SPORT_SLUGS.join(', ')}.`,
  })
  sport!: (typeof ESTABLISHMENT_SPORT_SLUGS)[number];

  @ApiPropertyOptional({ example: 'America/Bogota' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({ example: 'COP' })
  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @ApiProperty({
    description:
      'Llave de transferencias de la sede (4 a 120 caracteres, se recorta).',
    example: '**** **** **** 1234',
    minLength: 4,
    maxLength: 120,
  })
  @IsString()
  @IsNotEmpty()
  @Length(4, 120)
  transferKey!: string;

  @ApiProperty({
    description: 'Usuario que quedará como primer owner activo',
    format: 'uuid',
  })
  @IsUUID()
  ownerUserId!: string;
}