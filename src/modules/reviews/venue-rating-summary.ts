import type { PrismaService } from '@/prisma/prisma.service';
import type { VenueRating } from './venue-reviews.types';

/** Sede sin reseñas: no hay promedio que publicar. */
export const NO_VENUE_RATING: VenueRating = { average: null, count: 0 };

type ReviewPrisma = Pick<PrismaService, 'establishmentReview'>;

/**
 * Promedio con un decimal. El redondeo es a la décima más cercana para que el
 * portal pinte la misma media que calcula el cliente (4.25 → 4.3).
 */
export function roundRatingAverage(
  average: number | null | undefined,
): number | null {
  if (typeof average !== 'number' || !Number.isFinite(average)) return null;
  return Math.round(average * 10) / 10;
}

/**
 * Promedio y número de reseñas de cada sede en una sola consulta agregada.
 *
 * Las sedes sin reseñas no aparecen en el resultado: quien consulta usa
 * {@link NO_VENUE_RATING} para tratarlas como «sin calificación» y no como
 * cero estrellas.
 */
export async function loadVenueRatings(
  prisma: ReviewPrisma,
  establishmentIds: readonly string[],
): Promise<Map<string, VenueRating>> {
  const ratings = new Map<string, VenueRating>();
  const ids = [...new Set(establishmentIds.filter(Boolean))];
  if (ids.length === 0) return ratings;

  const rows = await prisma.establishmentReview.groupBy({
    by: ['establishmentId'],
    where: { establishmentId: { in: ids } },
    _avg: { rating: true },
    _count: { rating: true },
  });

  for (const row of rows) {
    if (row._count.rating === 0) continue;
    ratings.set(row.establishmentId, {
      average: roundRatingAverage(row._avg.rating),
      count: row._count.rating,
    });
  }

  return ratings;
}

/** Agregado de una sola sede; mismo formato que {@link loadVenueRatings}. */
export async function venueRating(
  prisma: ReviewPrisma,
  establishmentId: string,
): Promise<VenueRating> {
  const ratings = await loadVenueRatings(prisma, [establishmentId]);
  return ratings.get(establishmentId) ?? NO_VENUE_RATING;
}

/**
 * Lectura tolerante de {@link loadVenueRatings} para las pantallas públicas: si
 * el agregado falla, las sedes se publican como «sin calificación» en vez de
 * tumbar el catálogo entero. Un fallo al leer estrellas no puede impedir ver las
 * sedes; el error no se propaga.
 */
export async function loadVenueRatingsOrEmpty(
  prisma: ReviewPrisma,
  establishmentIds: readonly string[],
): Promise<Map<string, VenueRating>> {
  try {
    return await loadVenueRatings(prisma, establishmentIds);
  } catch {
    return new Map<string, VenueRating>();
  }
}

/** Agregado tolerante de una sede: si la lectura falla, `NO_VENUE_RATING`. */
export async function venueRatingOrEmpty(
  prisma: ReviewPrisma,
  establishmentId: string,
): Promise<VenueRating> {
  try {
    return await venueRating(prisma, establishmentId);
  } catch {
    return NO_VENUE_RATING;
  }
}
