import { GeocodingStatus } from '@prisma/client';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { geocodingQueryHash } from '@/modules/geocoding/geocoding-query';
import type { PublicVenueSummary } from '@/modules/establishments/establishments-catalog.service';
import type { ListMyVenuesQueryDto } from '@/modules/venue-recommendations/dto/list-my-venues-query.dto';
import type {
  MyVenueFeed,
  VenueFeedScope,
} from '@/modules/venue-recommendations/venue-recommendations.types';
import {
  CITY_WITHOUT_VENUES,
  HOME_CITY,
  HOME_CITY_UPPERCASE,
  OTHER_CITY,
  TEST_ADDRESS,
  THIRD_CITY,
  VENUE_ID,
  venueSummary,
} from '../../establishments/mocks/venue-summary-fixtures';

/**
 * Datos de prueba compartidos por las suites del feed de sedes del usuario.
 *
 * Sesión, consulta, catálogo activo y escenarios de alcance viven aquí; los
 * specs no declaran esos literales. Las ciudades se reexportan para que las
 * suites de este módulo importen un solo archivo.
 */

export {
  CITY_WITHOUT_VENUES,
  HOME_CITY,
  HOME_CITY_UPPERCASE,
  OTHER_CITY,
  THIRD_CITY,
};

/** Sesión autenticada de la app móvil. */
export const USER_ID = '11111111-1111-4111-8111-111111111111';
export const SESSION_ID = '22222222-2222-4222-8222-222222222222';
export const MOBILE_SESSION: AuthenticatedPrincipal = {
  userId: USER_ID,
  sessionId: SESSION_ID,
  client: 'mobile',
};

/** Valores que publica el feed en `scope` según qué sedes entraron. */
export const SCOPE_NEARBY: VenueFeedScope = 'nearby';
export const SCOPE_CITY: VenueFeedScope = 'city';
export const SCOPE_ALL: VenueFeedScope = 'all';

/** Punto del cliente en la ciudad de las sedes de prueba. */
export const HOME_POINT = { latitude: 4.65, longitude: -74.05 };
/** Punto sin ninguna sede dentro del radio. */
export const FAR_POINT = { latitude: 10, longitude: 10 };

/** Radio pedido en las pruebas y bordes del contrato. */
export const RADIUS_REQUESTED_KM = 5;
export const RADIUS_MIN_KM = 1;
export const RADIUS_DEFAULT_KM = 25;
export const RADIUS_MAX_KM = 200;

/** Paginación del contrato: mínimos, valores por defecto y tope. */
export const PAGE_MIN = 1;
export const PAGE_SIZE_MIN = 1;
export const PAGE_DEFAULT = 1;
export const PAGE_SIZE_DEFAULT = 12;
export const PAGE_SIZE_MAX = 48;
/** Consulta de la segunda página del feed de la ciudad (dos sedes por página). */
export const SECOND_PAGE_QUERY: ListMyVenuesQueryDto = {
  page: 2,
  pageSize: 2,
};
/** Páginas que ocupa el feed de la ciudad con `SECOND_PAGE_QUERY`. */
export const CITY_FEED_TOTAL_PAGES = 2;

/** Feed vacío: página por defecto sin sedes activas. */
export const EMPTY_PAGE = {
  page: PAGE_DEFAULT,
  pageSize: PAGE_SIZE_DEFAULT,
  total: 0,
  totalPages: 0,
};

/** Error de contrato que responde el feed ante una consulta inválida. */
export const INVALID_QUERY_ERROR = { status: 400, code: 'VALIDATION_ERROR' };

/** Consulta tal como llega por la URL: todos los valores son string. */
export const RAW_VALID_QUERY = {
  latitude: '-54.8',
  longitude: '-68.3',
  radiusKm: String(RADIUS_REQUESTED_KM),
  page: '2',
  pageSize: '24',
};

/** La misma consulta ya convertida a número por el DTO. */
export const PARSED_VALID_QUERY: ListMyVenuesQueryDto = {
  latitude: -54.8,
  longitude: -68.3,
  radiusKm: RADIUS_REQUESTED_KM,
  page: 2,
  pageSize: 24,
};

/** Bordes válidos: (0,0) con radio mínimo y tamaño máximo; (90,180) con radio máximo. */
export const VALID_EDGE_QUERIES: Array<Record<string, unknown>> = [
  {
    latitude: 0,
    longitude: 0,
    radiusKm: RADIUS_MIN_KM,
    page: PAGE_MIN,
    pageSize: PAGE_SIZE_MAX,
  },
  {
    latitude: 90,
    longitude: 180,
    radiusKm: RADIUS_MAX_KM,
    pageSize: PAGE_SIZE_MIN,
  },
];

/** Consultas fuera de contrato: etiqueta, consulta y propiedad que debe fallar. */
export const INVALID_QUERIES: Array<
  [label: string, query: Record<string, unknown>, property: string]
> = [
  ['una latitud fuera de rango', { latitude: 91 }, 'latitude'],
  ['una longitud fuera de rango', { longitude: -181 }, 'longitude'],
  ['un radio de menos de 1 km', { radiusKm: 0.5 }, 'radiusKm'],
  ['un radio mayor al máximo', { radiusKm: RADIUS_MAX_KM + 1 }, 'radiusKm'],
  ['un radio con dos decimales', { radiusKm: 2.55 }, 'radiusKm'],
  ['una página cero', { page: 0 }, 'page'],
  ['una página fraccionaria', { page: 1.5 }, 'page'],
  ['un tamaño de página cero', { pageSize: 0 }, 'pageSize'],
  [
    'un tamaño de página mayor al tope',
    { pageSize: PAGE_SIZE_MAX + 1 },
    'pageSize',
  ],
];

/** Feed de ejemplo que devuelve el servicio en la suite del controlador. */
export function myVenueFeed(overrides: Partial<MyVenueFeed> = {}): MyVenueFeed {
  const items = overrides.items ?? [venueSummary({ id: VENUE_ID })];
  return {
    scope: 'city',
    residenceCity: HOME_CITY,
    radiusKm: null,
    items,
    page: PAGE_DEFAULT,
    pageSize: PAGE_SIZE_DEFAULT,
    total: items.length,
    totalPages: items.length > 0 ? 1 : 0,
    ...overrides,
  };
}

/** Sede del catálogo activo que alimenta el doble de Prisma. */
export interface CatalogVenue {
  id: string;
  name: string;
  city: string;
  latitude?: number;
  longitude?: number;
  rating?: { average: number; count: number };
}

export const NEAR_HIGH_ID = 'sede-cerca-alta';
export const NEAR_LOW_ID = 'sede-cerca-baja';
export const OTHER_CITY_VENUE_ID = 'sede-otra-ciudad';
export const CITY_FAR_ID = 'sede-ciudad-lejos';
export const NO_COORDS_ID = 'sede-sin-coordenadas';

/** Promedio y conteo que publica la mejor calificada del catálogo. */
export const NEAR_HIGH_RATING = { average: 4.5, count: 2 };
/** Distancia (km) de la sede más cercana al punto del usuario. */
export const NEAR_HIGH_DISTANCE_KM = 0.1;

/**
 * Catálogo de prueba: dos sedes cerca del punto del usuario (una en su ciudad y
 * otra no), una sede de su ciudad lejos del punto y una sin coordenadas.
 */
export const CATALOG_VENUES: CatalogVenue[] = [
  {
    id: NEAR_HIGH_ID,
    name: 'Sede Cerca Alta',
    city: HOME_CITY,
    latitude: 4.6505,
    longitude: -74.0505,
    rating: NEAR_HIGH_RATING,
  },
  {
    id: NEAR_LOW_ID,
    name: 'Sede Cerca Baja',
    city: HOME_CITY,
    latitude: 4.66,
    longitude: -74.06,
    rating: { average: 2, count: 1 },
  },
  {
    id: OTHER_CITY_VENUE_ID,
    name: 'Sede Otra Ciudad',
    city: OTHER_CITY,
    latitude: 4.651,
    longitude: -74.051,
    rating: { average: 3, count: 1 },
  },
  {
    id: CITY_FAR_ID,
    name: 'Sede Ciudad Lejos',
    city: HOME_CITY,
    latitude: 4.785,
    longitude: -74.05,
  },
  {
    id: NO_COORDS_ID,
    name: 'Sede Sin Coordenadas',
    city: HOME_CITY,
  },
];

/** Filas que devuelve el `findMany` de sedes activas del catálogo. */
export function venueRows(venues: readonly CatalogVenue[] = CATALOG_VENUES) {
  return venues.map((venue) => ({
    id: venue.id,
    name: venue.name,
    slug: venue.id,
    description: null,
    address: TEST_ADDRESS,
    city: venue.city,
    imageUrl: null,
    latitude: venue.latitude ?? null,
    longitude: venue.longitude ?? null,
    geocodingStatus: GeocodingStatus.ok,
    geocodingQueryHash: geocodingQueryHash(TEST_ADDRESS, venue.city),
    logoUrl: null,
    primaryColor: null,
    secondaryColor: null,
    bannerUrl: null,
    spaces: [],
  }));
}

/** Filas que devuelve el `groupBy` de reseñas: solo las sedes con calificación. */
export function ratingRows(venues: readonly CatalogVenue[] = CATALOG_VENUES) {
  return venues
    .filter((venue) => venue.rating)
    .map((venue) => ({
      establishmentId: venue.id,
      _avg: { rating: venue.rating?.average },
      _count: { rating: venue.rating?.count },
    }));
}

/**
 * Perfil del usuario tal como lo devuelve Prisma: sin argumento usa la ciudad
 * de las sedes de prueba y con `null` no tiene ciudad de registro.
 */
export function profileRow(residenceCity: string | null = HOME_CITY) {
  return residenceCity === null ? null : { residenceCity };
}

/** Feed sin ubicación: sedes de la ciudad de registro ordenadas por calificación. */
export const CITY_FEED_IDS = [
  NEAR_HIGH_ID,
  NEAR_LOW_ID,
  CITY_FAR_ID,
  NO_COORDS_ID,
];
/** Feed con ubicación y radio pedido: solo las sedes dentro del radio. */
export const NEARBY_FEED_IDS = [NEAR_HIGH_ID, OTHER_CITY_VENUE_ID, NEAR_LOW_ID];
/** Feed con ubicación y radio por defecto: entra también la sede lejana de la ciudad. */
export const NEARBY_DEFAULT_FEED_IDS = [
  NEAR_HIGH_ID,
  OTHER_CITY_VENUE_ID,
  NEAR_LOW_ID,
  CITY_FAR_ID,
];
/** Feed sin ciudad de registro: todas las sedes activas. */
export const ALL_FEED_IDS = [
  NEAR_HIGH_ID,
  OTHER_CITY_VENUE_ID,
  NEAR_LOW_ID,
  CITY_FAR_ID,
  NO_COORDS_ID,
];
/** Segunda página del feed de la ciudad. */
export const CITY_FEED_PAGE_TWO_IDS = [CITY_FAR_ID, NO_COORDS_ID];

/** Sedes para el recorte por radio: una cerca, una lejos y una sin distancia. */
export const RADIUS_SCOPE_VENUES: PublicVenueSummary[] = [
  venueSummary({ id: 'sede-cerca', distanceKm: 1.2 }),
  venueSummary({ id: 'sede-lejos', distanceKm: 30 }),
  venueSummary({ id: 'sede-sin-distancia', distanceKm: null }),
];
export const RADIUS_SCOPE_VENUE_IDS = ['sede-cerca'];

/** Ninguna sede dentro del radio: una en la ciudad del perfil y otra fuera. */
export const FALLBACK_CITY_SCOPE_VENUES: PublicVenueSummary[] = [
  venueSummary({ id: 'sede-en-ciudad', city: HOME_CITY, distanceKm: 40 }),
  venueSummary({ id: 'sede-otra-ciudad', city: OTHER_CITY, distanceKm: 55 }),
];
export const FALLBACK_CITY_SCOPE_VENUE_IDS = ['sede-en-ciudad'];

/** Dos sedes de ciudades distintas: solo una es de la ciudad del perfil. */
export const RESIDENCE_CITY_SCOPE_VENUES: PublicVenueSummary[] = [
  venueSummary({ id: 'sede-bogota', city: HOME_CITY }),
  venueSummary({ id: 'sede-cali', city: THIRD_CITY }),
];
export const RESIDENCE_CITY_SCOPE_VENUE_IDS = ['sede-bogota'];
export const RESIDENCE_CITY_SCOPE_ALL_IDS = ['sede-bogota', 'sede-cali'];

/** Sede con ciudad y sede sin ciudad: el alcance `all` no filtra por ciudad. */
export const NO_RESIDENCE_SCOPE_VENUES: PublicVenueSummary[] = [
  venueSummary({ id: 'sede-con-ciudad', city: HOME_CITY }),
  venueSummary({ id: 'sede-sin-ciudad', city: null }),
];
export const NO_RESIDENCE_SCOPE_VENUE_IDS = ['sede-con-ciudad', 'sede-sin-ciudad'];

/**
 * Sede a 25,04 km del punto del usuario: queda fuera de un radio de 25 km con
 * la distancia exacta, aunque la distancia que se publica se redondee a 25.
 */
export const BORDER_RADIUS_VENUE_ID = 'sede-borde-radio';
export const BORDER_RADIUS_KM = 25;
export const BORDER_RADIUS_WIDER_KM = 26;
export const BORDER_RADIUS_PUBLISHED_KM = 25;
export const BORDER_RADIUS_VENUES: CatalogVenue[] = [
  {
    id: BORDER_RADIUS_VENUE_ID,
    name: 'Sede Borde Radio',
    city: HOME_CITY,
    latitude: 4.87519,
    longitude: HOME_POINT.longitude,
    rating: { average: 4, count: 1 },
  },
];
