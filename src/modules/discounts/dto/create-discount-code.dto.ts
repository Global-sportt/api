import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsISO8601,
  IsInt,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  DISCOUNT_CODE_MAX_PERCENTAGE,
  DISCOUNT_CODE_MIN_PERCENTAGE,
  DISCOUNT_CODE_PATTERN,
} from '../discount-code';

export class CreateDiscountCodeDto {
  @ApiProperty({
    example: 'VERANO10',
    minLength: 3,
    maxLength: 32,
    description:
      'Código único dentro de la sede. Se guarda en mayúsculas; admite letras, números, guiones y guiones bajos.',
  })
  @IsString()
  @Length(3, 32)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @Matches(DISCOUNT_CODE_PATTERN, {
    message:
      'El código debe empezar por letra o número y solo admite letras, números, guiones y guiones bajos.',
  })
  code!: string;

  @ApiProperty({
    example: 10,
    minimum: DISCOUNT_CODE_MIN_PERCENTAGE,
    maximum: DISCOUNT_CODE_MAX_PERCENTAGE,
    description: 'Porcentaje entero de descuento, mayor que 0 y hasta 100.',
  })
  @IsInt()
  @Min(DISCOUNT_CODE_MIN_PERCENTAGE)
  @Max(DISCOUNT_CODE_MAX_PERCENTAGE)
  percentage!: number;

  @ApiProperty({
    format: 'date-time',
    example: '2026-12-01T00:00:00.000Z',
    description: 'Inicio de la vigencia (ISO-8601).',
  })
  @IsISO8601({ strict: true })
  validFrom!: string;

  @ApiProperty({
    format: 'date-time',
    example: '2027-01-31T23:59:59.000Z',
    description: 'Fin de la vigencia, posterior a validFrom (ISO-8601).',
  })
  @IsISO8601({ strict: true })
  validUntil!: string;
}
