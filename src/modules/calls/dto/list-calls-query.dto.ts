import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export const CALLS_LIST_DEFAULT_LIMIT = 20;
export const CALLS_LIST_MAX_LIMIT = 50;

/**
 * Filtros del listado de convocatorias abiertas.
 *
 * `establishmentId` solo acota el feed a una sede: nunca amplía lo que el
 * solicitante puede ver, porque el permiso `call:read` ya se validó antes.
 */
export class ListCallsQueryDto {
  @ApiPropertyOptional({
    description: `Máximo de convocatorias por página (1–${CALLS_LIST_MAX_LIMIT}).`,
    minimum: 1,
    maximum: CALLS_LIST_MAX_LIMIT,
    default: CALLS_LIST_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'limit debe ser un entero.' })
  @Min(1, { message: 'limit debe ser mayor o igual a 1.' })
  @Max(CALLS_LIST_MAX_LIMIT, {
    message: `limit no puede superar ${CALLS_LIST_MAX_LIMIT}.`,
  })
  limit?: number;

  @ApiPropertyOptional({
    description: 'Cursor opaco de la página siguiente (`nextCursor`).',
  })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({
    description: 'Filtra las convocatorias de una sede concreta.',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('4', { message: 'establishmentId debe ser un UUID.' })
  establishmentId?: string;
}
