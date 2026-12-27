/**
 * Datos de prueba compartidos por las suites de suscripciones.
 *
 * Ninguno de estos valores vive en `.env`: el entorno solo guarda la
 * configuración comercial (moneda, precios, plazos) y aquí quedan los
 * identificadores, importes y fechas que usan los dobles de prueba.
 */

export const ACTOR_ID = '9d1c3b2a-5e4f-4a6b-8c7d-1e2f3a4b5c6d';
export const SUBSCRIPTION_ID = '0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b';
export const CHARGE_ID = '2b6c5d4e-3f4a-4b5c-8d6e-7f8a9b0c1d2e';
export const SECOND_CHARGE_ID = '3b5d7f91-2c4e-4a6b-9d8f-0e1c2b3d4f5a';
export const QUOTE_ID = '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b';
export const VENUE_ID = '7c9e2a10-3b4d-4f6a-8e1c-2d3f4a5b6c7d';
export const ESTABLISHMENT_ID = VENUE_ID;
export const PERIOD_ID = '3f1d2c3b-4a59-4687-9a0b-1c2d3e4f5a6b';
export const SECOND_PERIOD_ID = '2a4c6e80-1b3d-4f5a-8c7e-9d0b1a2c3e4f';
export const REPORT_ID = 'aa7a2b1c-3d4e-4f5a-8b6c-7d8e9f0a1b2c';
export const CAMPAIGN_ID = 'cc1a2b3c-4d5e-4f6a-8b7c-9d0e1f2a3b4c';

export const VENUE_NAME = 'Sede Centro';
export const OWNER_EMAIL = 'owner@example.test';
export const MASTER_EMAIL = 'master@example.test';
export const WEB_APP_URL = 'https://web.test';
export const LOCAL_WEB_APP_URL = 'http://localhost:5173';
export const LOCAL_API_PUBLIC_URL = 'http://localhost:3000/api/v1';
export const LOCAL_WEBHOOK_URL = 'http://localhost:3000/api/v1/webhooks/davipay/subscriptions';
export const GATEWAY_BASE_URL = 'https://gateway.test';
export const GATEWAY_CHECKOUT_SCRIPT_URL = 'https://gateway.test/checkout.js';

export const BASIC_PLAN_NAME = 'Básico';
export const PREMIUM_PLAN_NAME = 'Premium';
export const FREE_PLAN_NAME = 'Gratuito';
export const ENTERPRISE_PLAN_NAME = 'Enterprise';

export const CHARGE_REFERENCE = 'sub_ref';
export const SECOND_CHARGE_REFERENCE = 'sub_ref_2';

export const CHARGE_ROW_ID = 'charge-1';
export const SECOND_CHARGE_ROW_ID = 'charge-2';

export const CURRENCY = 'COP';
export const FOREIGN_CURRENCY = 'USD';
export const BASIC_MONTHLY_MINOR = 49_900n;
export const PREMIUM_MONTHLY_MINOR = 99_900n;

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
