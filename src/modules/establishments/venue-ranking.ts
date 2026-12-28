import type { PublicVenueSummary } from './establishments-catalog.service';

/** Desempates del ranking de sedes, según quién consulte. */
export interface VenueRankingOptions {
  /** Desempata por ciudad antes de la distancia (catálogo público con filtros). */
  withCity?: boolean;
  /** Desempata por cercanía; solo cuando el cliente envió su ubicación. */
  withDistance?: boolean;
}

/**
 * Orden del ranking de sedes: de la mejor a la peor calificada, con las sedes
 * sin reseñas al final («sin calificación» no es «cero estrellas»).
 *
 * A igualdad de promedio se desempata por ciudad (si se pide), por cercanía (si
 * el cliente envió su ubicación), por nombre y por id, para que la paginación
 * sea determinista. Lo comparten el catálogo público y el feed personalizado.
 */
export function compareVenueSummaries(
  left: PublicVenueSummary,
  right: PublicVenueSummary,
  options: VenueRankingOptions = {},
): number {
  const byRating = compareHighestFirst(left.ratingAverage, right.ratingAverage);
  if (byRating !== 0) return byRating;

  if (options.withCity) {
    const byCity = compareVenueText(left.city ?? '', right.city ?? '');
    if (byCity !== 0) return byCity;
  }

  if (options.withDistance) {
    const byDistance = compareLowestFirst(left.distanceKm, right.distanceKm);
    if (byDistance !== 0) return byDistance;
  }

  return (
    compareVenueText(left.name, right.name) ||
    compareVenueText(left.id, right.id)
  );
}

/** Texto ascendente y determinista (`<` por code unit), para nombres y slugs. */
export function compareVenueText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** Copia ordenada del arreglo recibido; nunca lo modifica en sitio. */
export function sortVenueSummaries(
  venues: readonly PublicVenueSummary[],
  options: VenueRankingOptions = {},
): PublicVenueSummary[] {
  return [...venues].sort((left, right) =>
    compareVenueSummaries(left, right, options),
  );
}

/** Promedio descendente; las sedes sin promedio van al final. */
function compareHighestFirst(
  left: number | null,
  right: number | null,
): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return right - left;
}

/** Distancia ascendente; las sedes sin coordenadas vigentes van al final. */
function compareLowestFirst(
  left: number | null,
  right: number | null,
): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left - right;
}
