import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';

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
