/**
 * Datos de prueba compartidos por las suites de configuración.
 *
 * Correos, URLs de servicios, orígenes CORS y endpoints usados por los dobles
 * de prueba. Los specs no deben declarar estos literales.
 */

export const MAIL_FROM = 'no-reply@example.com';

export const LOCAL_API_URL = 'http://localhost:3000';
export const LOCAL_WEB_APP_URL = 'http://localhost:5173';
export const EPAYCO_INSECURE_BASE_URL = 'http://apify.epayco.co';
export const EPAYCO_BASE_URL = 'https://apify.epayco.co';
export const EPAYCO_CHECKOUT_SCRIPT_URL = 'https://checkout.epayco.co/checkout-v2.js';
export const EPAYCO_INSECURE_CHECKOUT_SCRIPT_URL = 'http://checkout.epayco.co/checkout-v2.js';
export const EPAYCO_VALIDATION_URL = 'https://secure.epayco.co';
export const EPAYCO_INSECURE_VALIDATION_URL = 'http://secure.epayco.co';
export const EPAYCO_VALIDATION_QUERY_URL = 'https://secure.epayco.co?ref=1';
export const EPAYCO_VALIDATION_PATH_URL = 'https://secure.epayco.co/validation';
export const EPAYCO_VALIDATION_EMPTY_QUERY_URL = 'https://secure.epayco.co?';
export const EPAYCO_VALIDATION_EMPTY_QUERY_HASH_URL = 'https://secure.epayco.co?#';
export const EPAYCO_VALIDATION_HASH_URL = 'https://secure.epayco.co#';
export const EPAYCO_VALIDATION_FRAGMENT_URL = 'https://secure.epayco.co#frag';
export const EPAYCO_VALIDATION_SLASH_HASH_URL = 'https://secure.epayco.co/#';

export const LOCAL_GATEWAY_DEBUG_URL = 'http://127.0.0.1:9999';
export const LOCAL_R2_URL = 'http://acct.r2.cloudflarestorage.com';
export const R2_ENDPOINT = 'https://acct.r2.cloudflarestorage.com';
export const R2_ENDPOINT_WITH_QUERY = 'https://acct.r2.cloudflarestorage.com?x=1';
export const R2_ENDPOINT_WITH_PATH = 'https://acct.r2.cloudflarestorage.com/bucket';
export const R2_ENDPOINT_WITH_FRAGMENT = 'https://acct.r2.cloudflarestorage.com#frag';

export const CDN_PUBLIC_BASE_URL = 'https://cdn.example.com';
export const CDN_INSECURE_URL = 'http://cdn.example.com';
export const CDN_IMAGE_URL = 'https://cdn.example.com/imagen.png';
export const CDN_INSECURE_IMAGE_URL = 'http://cdn.example.com/imagen.png';

export const GATEWAY_BASE_URL = 'https://gateway.test';
export const GATEWAY_BASE_URL_WITH_SLASH = 'https://gateway.test/';
export const GATEWAY_CHECKOUT_SCRIPT_URL = 'https://gateway.test/checkout.js';
export const VALIDATION_BASE_URL = 'https://validation.test';
export const VALIDATION_BASE_URL_WITH_SLASH = 'https://validation.test/';

export const TEST_API_URL = 'https://api.test/';
export const TEST_API_PUBLIC_URL = 'https://api.test/api/v1';
export const PORTAL_PUBLIC_URL = 'https://globalsport.com';
export const APP_TEST_HASH_URL = 'https://app.test/#x';

export const APP_ORIGIN = 'https://app.example.com';
export const ADMIN_ORIGIN = 'https://admin.example.com';
export const ADMIN_ORIGIN_WITH_PORT = 'https://admin.example.com:8443';
export const APP_ORIGIN_LOGIN_URL = 'https://app.example.com/login';
export const PORTAL_WEB_APP_URL = 'https://portal.example.com';
export const WILDCARD_ORIGIN = 'https://*.example.com';
export const CORS_ORIGINS_LIST = 'https://app.example.com, https://admin.example.com:8443';
export const CORS_NORMALIZED_LIST =
  'https://APP.example.com/, http://localhost:5173, https://admin.example.com:8443';
