/**
 * Valores compartidos en suites e2e (fixture local, no credenciales reales).
 */

export const E2E_ORIGIN = 'http://localhost:5173';

export const E2E_TEST_PASSWORD = 'frase-segura-2026'; // NOSONAR
export const E2E_ALT_PASSWORD = 'otra-frase-segura-2026'; // NOSONAR
export const E2E_WEAK_PASSWORD_SAMPLE = 'password1234'; // NOSONAR

export const E2E_MISSING_USER_ID =
  '99999999-9999-4999-8999-999999999999';

/** Datos comunes de las sedes que crean las suites e2e. */
export const E2E_VENUE_TIMEZONE = 'America/Bogota';
export const E2E_CURRENCY = 'COP';

/** Sufijo único por corrida y correo de las personas de prueba. */
export function e2eSuffix(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

export function e2eEmail(prefix: string, label: string, suffix: string): string {
  return `${prefix}-${label}-${suffix}@example.test`;
}

/** Persona que crea una suite e2e con Prisma. */
export interface E2ePlayer {
  label: string;
  firstName: string;
  lastName: string;
}

/** Suite de reseñas: ciudad, dirección, cancha y personas. */
export const E2E_REVIEWS_CITY = 'Reviewsville';
export const E2E_REVIEWS_ADDRESS = 'Calle 100 #10-20';
export const E2E_REVIEWS_SPORT = 'futbol';
export const E2E_REVIEWS_NAME_PREFIX = 'Reviews';
export const E2E_REVIEWS_SLUG_PREFIX = 'reviews';
export const E2E_REVIEWS_SPACE_NAME = 'Cancha Reviews';
export const E2E_REVIEWS_SPACE_SLUG_PREFIX = 'cancha-reviews';
export const E2E_REVIEWS_VENUE_LABELS = {
  reviewed: 'uno',
  unreviewed: 'dos',
  inactive: 'tres',
};
export const E2E_PLAYER_ANA: E2ePlayer = {
  label: 'ana',
  firstName: 'Ana',
  lastName: 'Restrepo',
};
export const E2E_PLAYER_CARLOS: E2ePlayer = {
  label: 'carlos',
  firstName: 'Carlos',
  lastName: 'Gómez',
};
export const E2E_PLAYER_DIANA: E2ePlayer = {
  label: 'sin-reserva',
  firstName: 'Diana',
  lastName: 'Pérez',
};
/** Reseñas: persona con un bloqueo de calendario completado (no jugó). */
export const E2E_PLAYER_EVA: E2ePlayer = {
  label: 'bloqueo',
  firstName: 'Eva',
  lastName: 'Ríos',
};
export const E2E_AUTHOR_ANA = 'Ana R.';
export const E2E_AUTHOR_CARLOS = 'Carlos G.';
export const E2E_REVIEW_COMMENT_PADDED = '  Canchas impecables  ';
export const E2E_REVIEW_COMMENT = 'Canchas impecables';
export const E2E_REVIEW_SECOND_COMMENT = 'Muy bien';
export const E2E_REVIEW_TOO_LONG_COMMENT = 'x'.repeat(1001);
export const E2E_INVALID_RATINGS = [0, 6, 3.5];
export const E2E_BOOKING_CODE_PREFIX = 'RV';
export const E2E_BOOKING_STARTS_AT = new Date('2026-12-01T15:00:00.000Z');
export const E2E_BOOKING_ENDS_AT = new Date('2026-12-01T16:00:00.000Z');
export const E2E_BOOKING_TOTAL_MINOR = 30_000n;
export const E2E_PUBLIC_PAGE_SIZE = 48;
export const E2E_PUBLIC_ESTABLISHMENTS_PATH = '/api/v1/public/establishments';

/** Suite de recomendaciones: puntos geográficos. */
export const E2E_USER_POINT = { latitude: -54.8, longitude: -68.3 };
export const E2E_NEAR_HIGH_POINT = { latitude: -54.8005, longitude: -68.3005 };
export const E2E_OTHER_CITY_POINT = { latitude: -54.801, longitude: -68.301 };
export const E2E_NEAR_LOW_POINT = { latitude: -54.81, longitude: -68.31 };
export const E2E_CITY_FAR_POINT = { latitude: -54.94, longitude: -68.3 };
export const E2E_NOWHERE_POINT = { latitude: 0, longitude: 0 };

/** Suite de recomendaciones: etiquetas, sedes, personas y calificaciones. */
export const E2E_RECO_SLUG_PREFIX = 'ven-reco';
export const E2E_RECO_NAME_PREFIX = 'Sede';
export const E2E_RECO_ADDRESS_PREFIX = 'Calle';
export const E2E_RECO_ADDRESS_SUFFIX = '#20-30';
export const E2E_RECO_CITY_PREFIX = 'VenReco';
export const E2E_RECO_OTHER_CITY_PREFIX = 'VenReco Otra';
export const E2E_RECO_EMPTY_CITY_PREFIX = 'Sin Sedes';
export const E2E_RECO_VENUE_LABELS = {
  nearHigh: 'alta',
  nearLow: 'baja',
  cityFar: 'lejos',
  outOfCity: 'otra',
  suspended: 'suspendida',
};
export const E2E_RECO_USER_LABELS = {
  withCity: 'con-ciudad',
  withoutCity: 'sin-ciudad',
  withEmptyCity: 'ciudad-vacia',
  rater: 'calificador',
  secondRater: 'calificador-dos',
};
export const E2E_RECO_RATINGS = {
  nearHighFirst: 5,
  nearHighSecond: 4,
  nearLow: 2,
  outOfCity: 3,
};
export const E2E_RECO_QUERIES = {
  partialCoordinates: `?latitude=${E2E_USER_POINT.latitude}`,
  radiusZero: '?radiusKm=0',
  radiusTooWide: '?radiusKm=201',
  pageSizeTooBig: '?pageSize=49',
};

/** Query de cercanía armada con un punto y parámetros extra opcionales. */
export function pointQuery(
  point: { latitude: number; longitude: number },
  extra = '',
): string {
  const base = `?latitude=${point.latitude}&longitude=${point.longitude}`;
  return extra ? `${base}&${extra}` : base;
}