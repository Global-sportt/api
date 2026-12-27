/**
 * Datos de prueba compartidos por las suites de `common`.
 *
 * Identificadores, orígenes HTTP, URLs de medios, planes y contactos usados
 * por los dobles de prueba. Los specs no deben declarar estos literales.
 */

export const PLANS_ESTABLISHMENT_ID = '0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b';
export const OTHER_PLANS_ESTABLISHMENT_ID = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
export const ESTABLISHMENT_ID = '11111111-1111-4111-8111-111111111111';
export const OTHER_ESTABLISHMENT_ID = '22222222-2222-4222-8222-222222222222';
export const USER_ID = '11111111-1111-4111-8111-111111111111';
export const BOOKING_ID = '9f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
export const CURSOR_ID = '00000000-0000-4000-8000-000000000099';

export const REAL_DISPLAY_NAME = 'Nombre Real';
export const OWNER_NAME = 'Dueño de sede';
export const OWNER_SLUG = 'owner';
export const STAFF_SLUG = 'staff';
export const BASIC_PLAN_NAME = 'Básico';
export const FREE_PLAN_NAME = 'Gratuito';
export const PREMIUM_PLAN_NAME = 'Premium';

export const PERSON_EMAIL = 'persona@example.com';
export const PERSON_EMAIL_UPPERCASE = 'Persona@Example.com';
export const STAFF_EMAIL = 'staff@example.com';
export const STAFF_PHONE = '+57 300 000 0000';

export const CERBOS_URL = 'http://cerbos.test';
export const CERBOS_HEALTH_URL = 'http://cerbos.test/_cerbos/health';
export const CERBOS_CHECK_URL = 'http://cerbos.test/api/check/resources';
export const CERBOS_PLAN_URL = 'http://cerbos.test/api/plan/resources';
export const LOCAL_CERBOS_URL = 'http://127.0.0.1:3592';

export const LOCAL_API_URL = 'http://localhost:3000';
export const LOCAL_WEB_APP_URL = 'http://localhost:5173';
export const WILDCARD_ORIGIN = 'https://*.example.com';
export const APP_ORIGIN = 'https://app.example.com';
export const APP_ORIGIN_WITH_PORT = 'https://app.example.com:8443';
export const APP_ORIGIN_NORMALIZED = 'https://APP.Example.com/';
export const APP_ORIGIN_WITH_QUERY = 'https://app.example.com/?x=1';
export const APP_ORIGIN_WITH_FRAGMENT = 'https://app.example.com/#x';
export const APP_ORIGIN_WITH_PATH = 'https://app.example.com/app';
export const ADMIN_LOGIN_URL = 'https://admin.test/login';
export const TEST_ORIGIN_A = 'https://a.test';
export const TEST_ORIGIN_B = 'https://b.test';
export const APP_TEST_ORIGIN = 'https://app.test';
export const ORIGIN_LIST = 'https://app.test, https://app.test/ , *, https://admin.test/login';
export const EVIL_ORIGIN = 'https://evil.example';
export const GATEWAY_ORIGIN = 'https://pasarela.example';

export const MEDIA_BASE_URL = 'https://cdn.example.com/media/';
export const CDN_BASE_URL = 'http://cdn.example.com';
export const CDN_HTTP_MEDIA_URL = 'http://cdn.example.com/media/b.jpg';
export const CDN_CREDENTIALS_MEDIA_URL = 'https://u:p@cdn.example.com/media/b.jpg';
export const CDN_CREDENTIALS_URL = 'https://user:pass@cdn.example.com';
export const GENERIC_CREDENTIALS_URL = 'https://user:pass@example.com';
export const CDN_IMAGE_URL = 'http://cdn.example.com/a.jpg';
export const CDN_HTTPS_IMAGE_URL = 'https://cdn.example.com/a.jpg';
export const CDN_MEDIA_URL = 'https://cdn.example.com/media';
export const CDN_MEDIA_IMAGE_URL = 'https://cdn.example.com/media/a/b.jpg';
export const CDN_ESTABLISHMENT_IMAGE_URL = 'https://cdn.example.com/media/establishments/e1/a.jpg';
export const CDN_ESTABLISHMENT_PROFILE_URL = 'https://cdn.example.com/media/establishments/e1/profile/a.png';
export const CDN_OTHER_PATH_URL = 'https://cdn.example.com/otros/b.jpg';
export const EVIL_CDN_URL = 'https://cdn.example.com.evil.test/media/b.jpg';
export const FOREIGN_IMAGE_URL = 'https://otro.example.com/b.jpg';
export const FOREIGN_MEDIA_URL = 'https://otro.example.com/media/b.jpg';
