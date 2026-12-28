import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const VENUE_REVIEW_MAX_COMMENT = 1000;

/**
 * Calificación y reseña de una sede.
 *
 * `rating` es obligatorio (estrellas enteras de 1 a 5). `comment` es opcional:
 * una reseña puede ser solo estrellas, y un texto de puros espacios se guarda
 * como sin comentario. El mismo cuerpo sirve para crear y para actualizar,
 * porque hay una sola reseña por persona y sede.
 */
export class SaveVenueReviewDto {
  @ApiProperty({
    description: 'Calificación en estrellas: entero de 1 a 5.',
    minimum: 1,
    maximum: 5,
    example: 5,
  })
  @IsInt({ message: 'rating debe ser un entero de 1 a 5.' })
  @Min(1, { message: 'rating debe ser al menos 1.' })
  @Max(5, { message: 'rating no puede superar 5.' })
  rating!: number;

  @ApiPropertyOptional({
    description: `Comentario opcional (máx. ${VENUE_REVIEW_MAX_COMMENT} caracteres).`,
    maxLength: VENUE_REVIEW_MAX_COMMENT,
    example: 'Canchas impecables y atención muy buena.',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'comment debe ser texto.' })
  @MaxLength(VENUE_REVIEW_MAX_COMMENT, {
    message: `comment no puede superar ${VENUE_REVIEW_MAX_COMMENT} caracteres.`,
  })
  comment?: string;
}
