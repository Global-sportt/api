import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PublicVenueSummaryDto } from '@/modules/establishments/dto/establishment-response.dto';
import type { VenueFeedScope } from '../venue-recommendations.types';

/** Alcances que puede publicar el feed, en el orden del contrato. */
export const VENUE_FEED_SCOPES: readonly VenueFeedScope[] = [
  'nearby',
  'city',
  'all',
];

/**
 * Respuesta de `GET /me/venues`: el feed de sedes de la app móvil.
 *
 * Cada item tiene la misma forma que el catálogo público
 * (`PublicVenueSummaryDto`), con `ratingAverage`/`ratingCount` y `distanceKm`
 * cuando la app envió la ubicación.
 */
export class MyVenueFeedDto {
  @ApiProperty({
    enum: VENUE_FEED_SCOPES,
    example: 'city',
    description:
      'Alcance que acotó el feed: `nearby` (sedes dentro del radio del punto enviado), `city` (sedes de la ciudad de registro del perfil) o `all` (todas las sedes activas).',
  })
  scope!: VenueFeedScope;

  @ApiPropertyOptional({
    nullable: true,
    type: 'string',
    example: 'Bogotá',
    description:
      'Ciudad de registro que acotó el feed; `null` si el alcance no fue por ciudad.',
  })
  residenceCity!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: 'number',
    example: 25,
    description:
      'Radio en km que acotó el feed; `null` si el alcance no fue por cercanía.',
  })
  radiusKm!: number | null;

  @ApiProperty({
    type: [PublicVenueSummaryDto],
    description: 'Sedes de la página, de la mejor a la peor calificada.',
  })
  items!: PublicVenueSummaryDto[];

  @ApiProperty({ type: 'integer', example: 1 })
  page!: number;

  @ApiProperty({ type: 'integer', example: 12 })
  pageSize!: number;

  @ApiProperty({ type: 'integer', example: 3 })
  total!: number;

  @ApiProperty({ type: 'integer', example: 1 })
  totalPages!: number;
}
