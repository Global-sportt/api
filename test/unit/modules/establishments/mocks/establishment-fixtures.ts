/**
 * Datos de prueba compartidos por las suites de sedes/establecimientos.
 *
 * Direcciones, ciudades, contactos, slugs, URLs y monedas de los dobles de
 * prueba viven aquí; los specs deben importarlos en lugar de declararlos.
 */

export const OWNER_USER_ID = '00000000-0000-4000-8000-000000000001';
export const USER_ID = '11111111-1111-4111-8111-111111111111';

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
export const FOREIGN_CURRENCY = 'PEN';
