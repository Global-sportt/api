import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export const NEWS_LIST_DEFAULT_LIMIT = 20;
export const NEWS_LIST_MAX_LIMIT = 50;

/** Página de noticias: `limit` + cursor opaco (`items`, `nextCursor`). */
export class ListNewsQueryDto {
  @ApiPropertyOptional({
    description: `Máximo de noticias por página (1–${NEWS_LIST_MAX_LIMIT}).`,
    minimum: 1,
    maximum: NEWS_LIST_MAX_LIMIT,
    default: NEWS_LIST_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'limit debe ser un entero.' })
  @Min(1, { message: 'limit debe ser mayor o igual a 1.' })
  @Max(NEWS_LIST_MAX_LIMIT, {
    message: `limit no puede superar ${NEWS_LIST_MAX_LIMIT}.`,
  })
  limit?: number;

  @ApiPropertyOptional({
    description: 'Cursor opaco de la página siguiente (`nextCursor`).',
  })
  @IsOptional()
  @IsString()
  cursor?: string;
}
