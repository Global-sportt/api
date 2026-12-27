/**
 * Datos de prueba compartidos por las suites de pagos con tarjeta.
 *
 * Identificadores, URLs de la pasarela, monedas y datos de la cancha usados
 * por los dobles de prueba. Los specs no deben declarar estos literales.
 */

export const ESTABLISHMENT_ID = '0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b';
export const OTHER_ESTABLISHMENT_ID = '7c9e2a10-3b4d-4f6a-8e1c-2d3f4a5b6c7d';
export const CONFIRMATION_BOOKING_ID = '55555555-5555-4555-8555-555555555555';
export const BOOKING_ID = ESTABLISHMENT_ID;
export const PAYMENT_ID = '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b';
export const SETTLEMENT_ID = '2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d';
export const PLAYER_ID = '9d1c3b2a-5e4f-4a6b-8c7d-1e2f3a4b5c6d';

export const COURT_NAME = 'Cancha 1';
export const PLAYER_DISPLAY_NAME = 'Ana';
export const REFERENCE = 'cp-20261213-0001';

export const CURRENCY = 'COP';
export const FOREIGN_CURRENCY = 'USD';

export const LOCAL_API_PUBLIC_URL = 'http://localhost:3000/api/v1';
export const LOCAL_CONFIRMATION_URL = 'http://localhost:3000/api/v1/webhooks/davipay';
export const LOCAL_WEB_APP_URL = 'http://localhost:5173';
export const TEST_CONFIRMATION_URL = 'https://api.test/api/v1/webhooks/davipay';
export const TEST_CHECKOUT_SCRIPT_URL = 'https://checkout.test/script.js';
export const EVIL_VALIDATION_URL = 'https://evil.test/validation';
export const GATEWAY_BASE_URL = 'https://gateway.test';
export const GATEWAY_CHECKOUT_SCRIPT_URL = 'https://gateway.test/checkout.js';
export const GATEWAY_LOGIN_URL = 'https://gateway.test/login';
export const GATEWAY_SESSION_URL = 'https://gateway.test/payment/session/create';
export const VALIDATION_BASE_URL = 'https://validation.test';
export const VALIDATION_REFERENCE_URL = 'https://validation.test/validation/v1/reference/ref-1';
export const RESPONSE_URL = 'https://web.test/reservas/1';
