import type { PublicVenueSummary } from '@/modules/establishments/establishments-catalog.service';

/**
 * Alcance del feed de sedes:
 *  - `nearby`: sedes dentro del radio del punto que envió el cliente.
 *  - `city`: sedes de la ciudad de registro del perfil (sin ubicación, o
 *    cuando no hay ninguna sede dentro del radio).
 *  - `all`: todas las sedes activas (sin ubicación y sin ciudad registrada, o
 *    cuando la ciudad registrada no tiene sedes activas).
 */
export type VenueFeedScope = 'nearby' | 'city' | 'all';

/**
 * Feed de sedes del usuario autenticado.
 *
 * Cada item tiene la misma forma que publica el catálogo anónimo
 * (`PublicVenueSummary`), incluido `ratingAverage`/`ratingCount` y la distancia
 * cuando se envió la ubicación. El orden es siempre de la mejor a la peor
 * calificada, con las sedes sin reseñas al final.
 */
export interface MyVenueFeed {
  scope: VenueFeedScope;
  /** Ciudad de registro que acotó el feed; `null` si no se acotó por ciudad. */
  residenceCity: string | null;
  /** Radio en km que acotó el feed; `null` si no se acotó por cercanía. */
  radiusKm: number | null;
  items: PublicVenueSummary[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
