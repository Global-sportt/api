import { assertTestDatabaseUrl } from '@/config/test-database';

/**
 * `@cerbos/orm-prisma` is CommonJS but imports the ESM-only `@cerbos/core`
 * package. Node 22 can require ESM natively, but Jest's module runtime cannot;
 * the adapter only consumes `PlanKind` from that package at runtime. Mocking
 * those three constants keeps the real Prisma query-plan translator in the
 * e2e suite without adding a Babel/ESM transform to the Jest config.
 */
if (typeof jest !== 'undefined') {
  jest.mock('@cerbos/core', () => ({
    PlanKind: {
      ALWAYS_ALLOWED: 'KIND_ALWAYS_ALLOWED',
      ALWAYS_DENIED: 'KIND_ALWAYS_DENIED',
      CONDITIONAL: 'KIND_CONDITIONAL',
    },
  }));
}

process.env.NODE_ENV = 'test';
process.env.PORT = '3001';
process.env.API_PREFIX = 'api/v1';
process.env.API_PUBLIC_URL = 'http://localhost:3001';
process.env.WEB_APP_URL = 'http://localhost:5173';
process.env.CORS_ORIGINS = 'http://localhost:5173';
process.env.TRUST_PROXY = 'true';
process.env.ENABLE_DOCS = 'false';
process.env.LOG_LEVEL = 'silent';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://reservas:reservas@127.0.0.1:5432/reservas_test?schema=public';

// F-13: the suites truncate business and auth tables. Abort before any Prisma
// client is created if the URL does not target the dedicated test database.
assertTestDatabaseUrl(process.env.DATABASE_URL);

process.env.JWT_ACCESS_SECRET =
  'test-access-secret-0123456789-abcdefghijklmnopqrstuvwxyz';
process.env.JWT_ISSUER = 'reservas-api-test';
process.env.JWT_AUDIENCE = 'reservas-web-test';
process.env.ACCESS_TOKEN_TTL_SECONDS = '900';
process.env.REFRESH_TOKEN_TTL_DAYS = '30';
process.env.SESSION_ABSOLUTE_TTL_DAYS = '90';
process.env.PII_HASH_SECRET = 'test-pii-secret-0123456789';

process.env.COOKIE_SECURE = 'false';
process.env.COOKIE_SAME_SITE = 'lax';
process.env.COOKIE_DOMAIN = '';
process.env.AUTH_DEV_EXPOSE_TOKENS = 'true';

process.env.GOOGLE_CLIENT_ID = '';
process.env.GOOGLE_CLIENT_SECRET = '';
process.env.GOOGLE_REDIRECT_URI = '';

process.env.SMTP_HOST = '';
process.env.SMTP_PORT = '587';
process.env.SMTP_SECURE = 'false';
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.MAIL_FROM = '';

// Card payments run against the deterministic gateway: the signature and
// payload parsing are the real ones, only the outbound session call is skipped.
process.env.DAVIPAY_ENABLED = 'true';
process.env.DAVIPAY_USE_MOCK = 'true';
process.env.DAVIPAY_TEST_MODE = 'true';
process.env.DAVIPAY_PUBLIC_KEY = 'test-public-key';
process.env.DAVIPAY_PRIVATE_KEY = 'test-private-key';
process.env.DAVIPAY_CUSTOMER_ID = 'test-customer-id';
process.env.DAVIPAY_P_KEY = 'test-p-key';
process.env.DAVIPAY_BASE_URL = 'https://apify.epayco.test';
process.env.DAVIPAY_CHECKOUT_SCRIPT_URL = 'https://checkout.epayco.test/checkout-v2.js';
process.env.CARD_HOLD_TTL_MINUTES = '20';
