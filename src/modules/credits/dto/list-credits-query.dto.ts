import { CreditStatus } from '@prisma/client';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  CREDITS_DEFAULT_LIMIT,
  CREDITS_MAX_LIMIT,
} from '../credits.constants';

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Filtros del listado y del export. `nationalId` y el rango de creación se
 * combinan con AND: una cédula con `from`/`to` solo devuelve los créditos de
 * esa cédula creados dentro del rango.
 */
export class ListCreditsQueryDto {
  @ApiPropertyOptional({
    description: 'Cédula exacta del cliente deudor (se recorta el espacio).',
    maxLength: 40,
    example: '1020304050',
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() : (value as string),
  )
  @IsString({ message: 'nationalId debe ser texto.' })
  @MaxLength(40, { message: 'nationalId no puede superar 40 caracteres.' })
  nationalId?: string;

  @ApiPropertyOptional({
    enum: CreditStatus,
    description: 'Filtra por estado del crédito.',
  })
  @IsOptional()
  @IsEnum(CreditStatus, { message: 'status debe ser open o paid.' })
  status?: CreditStatus;

  @ApiPropertyOptional({
    example: '2026-12-01',
    description:
      'Fecha inicial inclusive de creación del crédito (YYYY-MM-DD, zona horaria de la sede).',
  })
  @IsOptional()
  @Matches(DATE_ONLY_PATTERN, {
    message: 'from debe tener formato YYYY-MM-DD.',
  })
  from?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description:
      'Fecha final inclusive de creación del crédito (YYYY-MM-DD, zona horaria de la sede).',
  })
  @IsOptional()
  @Matches(DATE_ONLY_PATTERN, {
    message: 'to debe tener formato YYYY-MM-DD.',
  })
  to?: string;

  @ApiPropertyOptional({
    description: `Cantidad máxima de créditos por página (1–${CREDITS_MAX_LIMIT}).`,
    minimum: 1,
    maximum: CREDITS_MAX_LIMIT,
    default: CREDITS_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'limit debe ser un entero.' })
  @Min(1, { message: 'limit debe ser mayor o igual a 1.' })
  @Max(CREDITS_MAX_LIMIT, {
    message: `limit no puede superar ${CREDITS_MAX_LIMIT}.`,
  })
  limit?: number;

  @ApiPropertyOptional({
    description: 'Cursor opaco para la página siguiente (devuelto en `nextCursor`).',
  })
  @IsOptional()
  @IsString({ message: 'cursor debe ser texto.' })
  cursor?: string;
}
