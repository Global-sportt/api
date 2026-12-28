import type { PublicVenueSummary } from '@/modules/establishments/establishments-catalog.service';
import {
  CITY,
  ESTABLISHMENT_ID,
  OTHER_CITY,
  TEST_ADDRESS,
  THIRD_CITY,
} from './establishment-fixtures';

/**
 * Doble de sede pública compartido por las suites de catálogo, orden y
 * recomendaciones.
 *
 * Ciudades, nombres, ids y los escenarios de orden de las sedes de prueba viven
 * aquí: los specs no declaran esos literales, consumen estos dobles.
 */

export { OTHER_CITY, TEST_ADDRESS, THIRD_CITY };

/** Ciudad de las sedes de prueba (la misma `CITY` de `establishment-fixtures`). */
export const HOME_CITY = CITY;
/** La ciudad como la escribe la persona, sin tilde ni mayúsculas: se compara por slug. */
export const HOME_CITY_UPPERCASE = 'BOGOTA';
/** Ciudad de registro que no tiene ninguna sede activa. */
export const CITY_WITHOUT_VENUES = 'Pasto';

export const VENUE_ID = ESTABLISHMENT_ID;
export const VENUE_SLUG = 'sede-uno';
export const VENUE_NAME = 'Sede Uno';
export const VENUE_SPORT = 'futbol';

/** Nombres para el desempate por nombre. */
export const NORTH_VENUE_NAME = 'Sede Norte';
export const SOUTH_VENUE_NAME = 'Sede Sur';
export const TIED_VENUE_NAME = 'Sede Igual';
export const ZETA_VENUE_NAME = 'Sede Zeta';

/** Sede pública neutra: sin distancia, sin reseñas y sin marca. */
export function venueSummary(
  overrides: Partial<PublicVenueSummary> = {},
): PublicVenueSummary {
  return {
    id: VENUE_ID,
    slug: VENUE_SLUG,
    name: VENUE_NAME,
    city: HOME_CITY,
    address: TEST_ADDRESS,
    sports: [VENUE_SPORT],
    distanceKm: null,
    logoUrl: null,
    primaryColor: null,
    secondaryColor: null,
    bannerUrl: null,
    imageUrl: null,
    photoUrl: null,
    ratingAverage: null,
    ratingCount: 0,
    ...overrides,
  };
}

/** Ids de un listado de sedes, en el orden recibido. */
export function venueIds(venues: readonly PublicVenueSummary[]): string[] {
  return venues.map((venue) => venue.id);
}

/** Sedes con calificación: la mejor primero y las sedes sin reseñas al final. */
export const RATED_VENUES: PublicVenueSummary[] = [
  venueSummary({ id: 'sin-resenas', ratingAverage: null, ratingCount: 0 }),
  venueSummary({ id: 'tres-estrellas', ratingAverage: 3, ratingCount: 4 }),
  venueSummary({ id: 'cinco-estrellas', ratingAverage: 5, ratingCount: 2 }),
  venueSummary({ id: 'cero-estrellas', ratingAverage: 0, ratingCount: 1 }),
];
export const RATED_VENUE_IDS = [
  'cinco-estrellas',
  'tres-estrellas',
  'cero-estrellas',
  'sin-resenas',
];

/**
 * Mismo promedio (4★): el catálogo público desempata por ciudad antes que por
 * cercanía. La ciudad vacía ordena primero (`'' < 'Bogotá'`).
 */
export const CITY_TIE_VENUES: PublicVenueSummary[] = [
  venueSummary({ id: 'sede-medellin', city: OTHER_CITY, ratingAverage: 4 }),
  venueSummary({
    id: 'sede-bogota-lejos',
    city: HOME_CITY,
    ratingAverage: 4,
    distanceKm: 9,
  }),
  venueSummary({
    id: 'sede-bogota-cerca',
    city: HOME_CITY,
    ratingAverage: 4,
    distanceKm: 1,
  }),
  venueSummary({ id: 'sede-sin-ciudad', city: null, ratingAverage: 4 }),
];
export const CITY_TIE_VENUE_IDS = [
  'sede-sin-ciudad',
  'sede-bogota-cerca',
  'sede-bogota-lejos',
  'sede-medellin',
];

/**
 * Mismo promedio sin el desempate por ciudad: gana la más cercana y las sedes
 * sin coordenadas vigentes van al final.
 */
export const DISTANCE_TIE_VENUES: PublicVenueSummary[] = [
  venueSummary({
    id: 'sede-lejos',
    city: OTHER_CITY,
    ratingAverage: 4,
    distanceKm: 9.5,
  }),
  venueSummary({
    id: 'sede-cerca',
    city: HOME_CITY,
    ratingAverage: 4,
    distanceKm: 1.2,
  }),
  venueSummary({ id: 'sede-sin-coordenadas', ratingAverage: 4 }),
];
export const DISTANCE_TIE_VENUE_IDS = [
  'sede-cerca',
  'sede-lejos',
  'sede-sin-coordenadas',
];

/**
 * Mismo promedio sin ubicación del cliente: desempata por nombre, no por
 * distancia (la sede más cercana es la del nombre posterior).
 */
export const NAME_TIE_VENUES: PublicVenueSummary[] = [
  venueSummary({
    id: 'sede-b',
    name: SOUTH_VENUE_NAME,
    ratingAverage: 4,
    distanceKm: 1,
  }),
  venueSummary({
    id: 'sede-a',
    name: NORTH_VENUE_NAME,
    ratingAverage: 4,
    distanceKm: 90,
  }),
];
export const NAME_TIE_VENUE_IDS = ['sede-a', 'sede-b'];

/** Mismo promedio y mismo nombre: desempata por id para paginar de forma determinista. */
export const ID_TIE_VENUES: PublicVenueSummary[] = [
  venueSummary({ id: 'sede-b', name: TIED_VENUE_NAME, ratingAverage: 4 }),
  venueSummary({ id: 'sede-a', name: TIED_VENUE_NAME, ratingAverage: 4 }),
  venueSummary({ id: 'sede-z', name: ZETA_VENUE_NAME, ratingAverage: 4 }),
];
export const ID_TIE_VENUE_IDS = ['sede-a', 'sede-b', 'sede-z'];

/** Arreglo desordenado: ordenarlo no debe modificar el original. */
export const UNSORTED_VENUES: PublicVenueSummary[] = [
  venueSummary({ id: 'sede-dos-estrellas', ratingAverage: 2 }),
  venueSummary({ id: 'sede-cinco-estrellas', ratingAverage: 5 }),
];
export const UNSORTED_VENUE_IDS = [
  'sede-dos-estrellas',
  'sede-cinco-estrellas',
];
