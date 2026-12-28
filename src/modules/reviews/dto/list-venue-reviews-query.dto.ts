import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export const VENUE_REVIEWS_DEFAULT_LIMIT = 10;
export const VENUE_REVIEWS_MAX_LIMIT = 50;

/** Página de reseñas de una sede: `limit` + cursor opaco (`items`, `nextCursor`). */
export class ListVenueReviewsQueryDto {
  @ApiPropertyOptional({
    description: `Máximo de reseñas por página (1–${VENUE_REVIEWS_MAX_LIMIT}).`,
    minimum: 1,
    maximum: VENUE_REVIEWS_MAX_LIMIT,
    default: VENUE_REVIEWS_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'limit debe ser un entero.' })
  @Min(1, { message: 'limit debe ser mayor o igual a 1.' })
  @Max(VENUE_REVIEWS_MAX_LIMIT, {
    message: `limit no puede superar ${VENUE_REVIEWS_MAX_LIMIT}.`,
  })
  limit?: number;

  @ApiPropertyOptional({
    description: 'Cursor opaco de la página siguiente (`nextCursor`).',
  })
  @IsOptional()
  @IsString()
  cursor?: string;
}
