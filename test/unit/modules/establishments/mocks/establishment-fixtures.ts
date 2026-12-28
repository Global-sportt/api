/**
 * Datos de prueba compartidos por las suites de sedes/establecimientos.
 *
 * Direcciones, ciudades, contactos, slugs, URLs, monedas, identificadores de
 * actores/membresías, coordenadas y textos de los dobles de prueba viven aquí;
 * los specs deben importarlos en lugar de declararlos.
 */

import { GeocodingStatus } from '@prisma/client';
import type { GeocodingResult } from '@/modules/geocoding/geocoding.types';

export const OWNER_USER_ID = '00000000-0000-4000-8000-000000000001';
export const USER_ID = '11111111-1111-4111-8111-111111111111';

export const ESTABLISHMENT_ID = 'e1';
/** Usuario autenticado que firma la petición en las pruebas de controladores. */
export const ACTOR_USER_ID = 'user-1';

/** Actores que ejecutan las acciones auditadas. */
export const ADMIN_ACTOR_ID = 'admin-1';
export const OWNER_ACTOR_ID = 'owner-1';
export const OWNER_ACCOUNT_ID = 'u-owner';
export const TARGET_ACCOUNT_ID = 'u-target';
export const STAFF_ACCOUNT_ID = 'u-staff';
export const SESSION_ID = 'session-1';
export const SECOND_SESSION_ID = 's-1';
export const REQUEST_ID = 'request-1';

/** Membresías, grupos y recursos por defecto de los dobles de Prisma. */
export const OWNER_MEMBERSHIP_ID = 'm-owner';
export const STAFF_MEMBERSHIP_ID = 'm-staff';
export const EXISTING_MEMBERSHIP_ID = 'm-existing';
export const NEW_MEMBERSHIP_ID = 'm-new';
export const OTHER_MEMBERSHIP_ID = 'm-other';
export const TARGET_MEMBERSHIP_ID = 'm-1';
export const OWNER_MEMBERSHIP_ROW_ID = 'membership-1';
export const OWNER_GROUP_ID = 'group-owner-e1';
export const STAFF_GROUP_ID = 'group-staff-e1';
export const DEFAULT_SPACE_ID = 'space-1';
export const DEFAULT_SPACE_ROW_ID = 'space-default';
export const SPACE_ROW_ID = 's1';
export const SECOND_SPACE_ID = 's2';
export const FREE_PLAN_ID = 'free';
export const OWNER_SYSTEM_KEY = 'establishment:owner';

/** Zonas horarias y marcas de tiempo de los dobles. */
export const VENUE_TIMEZONE = 'America/Bogota';
export const FOREIGN_TIMEZONE = 'America/Lima';
export const INVALID_TIMEZONE = 'No/Existe';
export const VENUE_CREATED_AT = new Date('2026-11-26T12:00:00.000Z');
export const RECEIPT_CREATED_AT = new Date('2026-12-10T22:00:00.000Z');

/** Coordenadas de las sedes, del cliente y del geocodificador. */
export const VENUE_LATITUDE = 4.6533;
export const VENUE_LONGITUDE = -74.0836;
export const CLIENT_LATITUDE = 4.65;
export const CLIENT_LONGITUDE = -74.05;
export const GEOCODED_LATITUDE = 4.7;
export const GEOCODED_LONGITUDE = -74.1;
export const FAR_LATITUDE = 4.75;
export const DECIMAL_SAMPLE = 4.5;
export const DECIMAL_SAMPLE_TEXT = '4.5';
export const NON_NUMERIC_COORDINATE = 'sin número';

/** Hashes de consulta de geocodificación de una dirección anterior. */
export const STALE_HASH_ALPHA = 'a'.repeat(64);
export const STALE_HASH_BETA = 'b'.repeat(64);
export const STALE_HASH_GAMMA = 'c'.repeat(64);

export const LOOKUP_FAILURE_MESSAGE = 'db down';
export const WRITE_FAILURE_MESSAGE = 'write failed';

export const UNKNOWN_SPORT = 'cricket';
export const INVALID_SPORT = 'invalido';
export const SPORT_DISPLAY_INPUT = ' Fútbol ';

export const DEMO_TRANSFER_KEY = 'llave-demo';
export const ORIGINAL_TRANSFER_REFERENCE = 'referencia-original';
export const ROTATED_TRANSFER_KEY = 'nueva-llave-2026';
export const PADDED_ROTATED_TRANSFER_KEY = '  nueva-llave-2026  ';
export const SHORT_TRANSFER_KEY = 'abc';
export const OVER_LONG_TRANSFER_KEY = 'x'.repeat(121);
export const IDEMPOTENCY_KEY = 'alta-norte';

export const ADDRESS = 'Calle 1';
export const ADDRESS_TEN = 'Calle 10';
export const ADDRESS_123 = 'Calle 123';
export const TEST_ADDRESS = 'Calle 123 #45-67';
export const ADDRESS_SIMPSONS = 'Av. Siempreviva 742';
export const OTHER_ADDRESS = 'Otra dirección';
export const PADDED_ADDRESS = ' Calle 1 ';

export const CITY = 'Bogotá';
export const OTHER_CITY = 'Medellín';
export const THIRD_CITY = 'Cali';
export const PADDED_CITY = ' Medellín ';

export const VENUE_NAME = 'Sede';
export const PADDED_VENUE_NAME = ' Sede ';
export const NORTH_VENUE_NAME = 'Sede Norte';
export const COURT_NAME = 'Cancha Norte';
export const RENOVATED_COURT_NAME = 'Cancha Norte Renovada';
export const MAIN_COURT_NAME = 'Cancha principal';
export const SECOND_COURT_NAME = 'Cancha dos';
export const OWNER_NAME = 'Dueño de sede';
export const NO_DOT_NAME = 'Sin punto';
export const NEAR_NAME = 'Cerca';
export const FAR_NAME = 'Lejos';
export const OTHER_NAME = 'Otra';
export const STAFF_NAME = 'Staff';

export const SPORT_INPUT = ' FUTBOL ';
export const TRANSFER_KEY = 'llave-transferencia-unitaria';
export const OTHER_TRANSFER_KEY = 'otra referencia';

export const CONTACT_EMAIL = 'contacto@example.com';
export const VENUE_CONTACT_EMAIL = 'contacto@sede.example';
export const RESERVATIONS_EMAIL = 'reservas@cancha.example';
export const VENUE_EMAIL = 'sede@example.com';
export const VENUE_EMAIL_UPPERCASE = 'Sede@EXAMPLE.com';

export const CONTACT_PHONE = '+51 999 888 777';
export const SECOND_CONTACT_PHONE = '+57 300 000 0000';
export const LOCAL_CONTACT_PHONE = '+57 601 555 0101';
export const SHORT_CONTACT_PHONE = '5550101';

export const SLUG = 'sede';
export const NORTH_SLUG = 'sede-norte';
export const COURT_SLUG = 'cancha-norte';
export const COURT_TWO_SLUG = 'cancha-dos';
export const MAIN_SLUG = 'principal';
export const BOGOTA_SLUG = 'bogota';
export const MEDELLIN_SLUG = 'medellin';
export const NEAR_SLUG = 'cerca';
export const FAR_SLUG = 'lejos';
export const OTHER_SLUG = 'otra';
export const NO_DOT_SLUG = 'sin-punto';
export const SECOND_ESTABLISHMENT_SLUG = 'e2';
export const THIRD_ESTABLISHMENT_SLUG = 'e3';
export const PHOTO_SLUG = 'foto';
export const LOGO_SLUG = 'logo';
// `SOCCER_SLUG` y `STAFF_SLUG` se declaran con `as const`: los DTO de `src` tipan
// `sport` y `groupSlug` como uniones de literales (`'futbol' | …`, `'owner' | 'staff'`),
// no como `string`.
export const SOCCER_SLUG = 'futbol' as const;
export const PADEL_SLUG = 'padel';
export const OWNER_SLUG = 'owner';
export const STAFF_SLUG = 'staff' as const;

export const PUBLIC_BASE_URL = 'https://cdn.example.com';
export const PROFILE_IMAGE_URL = 'https://cdn.example.com/establishments/e1/profile/a.jpg';
export const PROFILE_BANNER_URL = 'https://cdn.example.com/establishments/e1/profile/banner.png';
export const PROFILE_LOGO_URL = 'https://cdn.example.com/establishments/e1/profile/logo.png';
export const BANNER_URL = 'http://cdn.example.com/banner.png';
export const EVIL_IMAGE_URL = 'https://cdn.example.com.evil.test/a.jpg';
export const EVIL_BANNER_URL = 'https://cdn.example.com.evil.test/banner.png';
export const OTHER_IMAGE_URL = 'https://otro.example.com/a.jpg';
export const OTHER_LOGO_URL = 'https://otro.example.com/logo.png';

export const CURRENCY = 'COP';
export const CURRENCY_LOWERCASE = 'cop';
export const FOREIGN_CURRENCY = 'PEN';

/** Textos del perfil de la sede y longitudes fuera de contrato. */
export const VENUE_DESCRIPTION = 'Sede con dos canchas.';
export const BRANDING_DESCRIPTION =
  'Canchas de fútbol 5 y pádel en el norte de Bogotá.';
export const CANCELLATION_POLICY = 'Cancelación sin costo hasta 24 h antes.';
export const USAGE_POLICY = 'Uso exclusivo para actividades deportivas.';
export const VENUE_RULES = 'Prohibido ingresar con alimentos.';
export const BLANK_TEXT = '   ';
export const TWO_SPACE_TEXT = '  ';
/** Cliente de sesión y cargas que no cumplen el tipo esperado por el DTO. */
export const CLIENT_WEB = 'web' as const;
export const NOT_A_BOOLEAN = 'si';
export const NOT_A_STRING_PAYLOAD = { nested: true };
export const OVER_LONG_POLICY = 'x'.repeat(4001);
export const OVER_LONG_ADDRESS_TEXT = 'x'.repeat(301);
export const OVER_LONG_PHONE_TEXT = '1'.repeat(41);

/** Colores, portadas y rutas de imagen de la marca. */
export const PRIMARY_COLOR = '#082b55';
export const SECONDARY_COLOR = '#087cc1';
export const INVALID_COLOR = 'azul';
export const SHORT_HEX_COLOR = '#12345';
export const LONG_HEX_COLOR = '#1234567';
export const RELATIVE_LOGO_URL = '//cdn.example.com/logo.png';
export const TOO_LONG_IMAGE_URL = `https://cdn.example.com/${'x'.repeat(500)}.jpg`;
export const STATIC_VENUE_IMAGE_PATH = '/static/sede.jpg';
export const DEFAULT_SPACE_IMAGE_PATH = '/static/futbol.jpg';
export const SEDE_PHOTO_PATH = '/brands/sede.jpg';
export const SEDE_LOGO_PATH = '/brands/logo.png';
export const NORTH_LOGO_PATH = '/brands/norte.png';
export const NORTH_BANNER_PATH = '/brands/norte-banner.png';
export const NORTH_PHOTO_PATH = '/brands/norte-sede.jpg';

/** Ruta pública de la portada de cada deporte. */
export function sportCoverPath(sport: string): string {
  return `/static/space-covers/${sport}.jpg`;
}

/** Horario de apertura de la cancha de prueba (06:00 a 22:00). */
export const WEEKDAY_HOURS = {
  dayOfWeek: 1,
  opensAtMinutes: 360,
  closesAtMinutes: 1320,
};

/** Catálogo público: tamaño de página por defecto y slugs de búsqueda. */
export const CATALOG_DEFAULT_PAGE_SIZE = 12;
export const UNKNOWN_VENUE_SLUG = 'no-existe';
export const SUPPORTED_PAGE_SIZES = [2, 48];

/** Sedes con y sin reseñas del catálogo y del perfil público. */
export const UNREVIEWED_VENUE_ID = 'sin-resenas';
export const UNREVIEWED_VENUE_NAME = 'Sede sin reseñas';
export const GOOD_VENUE_ID = 'buena';
export const GOOD_VENUE_NAME = 'Sede buena';
export const TOP_VENUE_ID = 'excelente';
export const TOP_VENUE_NAME = 'Sede excelente';
export const OTHER_CITY_VENUE_ID = 'otra-ciudad';
export const PAGED_VENUE_LABELS = ['a', 'b', 'c'];
export const pagedVenueName = (label: string): string => `Sede ${label}`;
export const GOOD_VENUE_RATING = { average: 4.25, count: 4 };
export const GOOD_VENUE_AVERAGE_ROUNDED = 4.3;
export const TOP_VENUE_RATING = { average: 5, count: 1 };
export const PROFILE_RATING = { average: 4.5, count: 2 };

/** Resultados del geocodificador en sus tres desenlaces. */
export const GEOCODE_OK: GeocodingResult = {
  status: 'ok',
  latitude: GEOCODED_LATITUDE,
  longitude: GEOCODED_LONGITUDE,
  city: CITY,
  reason: null,
};
export const GEOCODE_FAILED: GeocodingResult = {
  status: 'failed',
  latitude: null,
  longitude: null,
  city: null,
  reason: 'provider_error',
};
export const GEOCODE_UNAVAILABLE: GeocodingResult = {
  status: 'unavailable',
  latitude: null,
  longitude: null,
  city: null,
  reason: 'not_configured',
};

/** Coordenadas vigentes que la sede devuelve sin volver a geocodificar. */
export const GEOCODED_VIEW = {
  city: CITY,
  latitude: VENUE_LATITUDE,
  longitude: VENUE_LONGITUDE,
  geocodingStatus: GeocodingStatus.ok,
};
