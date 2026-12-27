/**
 * Datos de prueba compartidos por las suites de subida de archivos.
 *
 * Identificadores, endpoints de R2 y URLs públicas usados por los dobles de
 * prueba. Los specs no deben declarar estos literales.
 */

export const OWNER_ID = '11111111-1111-4111-8111-111111111111';
export const OTHER_OWNER_ID = '22222222-2222-4222-8222-222222222222';
export const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
export const OTHER_ESTABLISHMENT_ID = '44444444-4444-4444-8444-444444444444';
export const SPACE_ID = '55555555-5555-4555-8555-555555555555';

export const R2_ENDPOINT = 'https://acct123.r2.cloudflarestorage.com';
export const R2_INSECURE_ENDPOINT = 'http://acct123.test';
export const R2_ENDPOINT_WITH_QUERY = 'https://acct123.r2.cloudflarestorage.com?x=1';
export const R2_ENDPOINT_WITH_SLASH = 'https://acct123.r2.cloudflarestorage.com/';
export const R2_ENDPOINT_WITH_PATH = 'https://acct123.r2.cloudflarestorage.com/bucket';
export const R2_ENDPOINT_WITH_FRAGMENT = 'https://acct123.r2.cloudflarestorage.com#frag';
export const PUBLIC_BASE_URL = 'https://cdn.example.com';
