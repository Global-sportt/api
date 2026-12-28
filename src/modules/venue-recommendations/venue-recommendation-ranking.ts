import type { PublicVenueSummary } from '@/modules/establishments/establishments-catalog.service';
import { sortVenueSummaries } from '@/modules/establishments/venue-ranking';

/**
 * Orden del feed: de la mejor a la peor calificada, con las sedes sin reseñas
 * al final («sin calificación» no es «cero estrellas»).
 *
 * A igualdad de promedio gana la más cercana (solo cuando el cliente envió su
 * ubicación), después el nombre y por último el id, para que la paginación sea
 * determinista. Es el mismo comparador del catálogo público
 * (`compareVenueSummaries`), sin el desempate por ciudad: el feed ya viene
 * acotado a una ciudad o a un radio.
 */
export function sortRecommendedVenues(
  venues: readonly PublicVenueSummary[],
  withDistance: boolean,
): PublicVenueSummary[] {
  return sortVenueSummaries(venues, { withDistance });
}
