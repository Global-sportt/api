import { AppConfigService } from '@/config/app-config.service';
import { ADMIN_ORIGIN, ADMIN_ORIGIN_WITH_PORT, APP_ORIGIN, APP_ORIGIN_LOGIN_URL, CORS_NORMALIZED_LIST, GATEWAY_BASE_URL, GATEWAY_BASE_URL_WITH_SLASH, GATEWAY_CHECKOUT_SCRIPT_URL, LOCAL_API_URL, LOCAL_WEB_APP_URL, PORTAL_WEB_APP_URL, TEST_API_PUBLIC_URL, TEST_API_URL, VALIDATION_BASE_URL, VALIDATION_BASE_URL_WITH_SLASH } from './mocks/config-fixtures';


const BASE_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5432/reservas_test',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
  PII_HASH_SECRET: 'y'.repeat(16),
  API_PUBLIC_URL: LOCAL_API_URL,
  API_PREFIX: 'api/v1',
  WEB_APP_URL: LOCAL_WEB_APP_URL,
};

const CARD_KEYS = [
  'CARD_HOLD_TTL_MINUTES',
  'PLATFORM_FEE_RATE',
  'DAVIPAY_ENABLED',
  'DAVIPAY_USE_MOCK',
  'DAVIPAY_TEST_MODE',
  'DAVIPAY_BASE_URL',
  'DAVIPAY_CHECKOUT_SCRIPT_URL',
  'DAVIPAY_VALIDATION_BASE_URL',
  'DAVIPAY_PUBLIC_KEY',
  'DAVIPAY_PRIVATE_KEY',
  'DAVIPAY_CUSTOMER_ID',
  'DAVIPAY_P_KEY',
  'DAVIPAY_REJECT_INTERNATIONAL',
  'DAVIPAY_INTL_SURCHARGE_RATE',
] as const;

// Claves de entorno que tocan los specs: se limpian antes de cada caso y se
// restauran al terminar, para que un describe no filtre valores al otro.
const ENV_KEYS = [
  ...Object.keys(BASE_ENV),
  ...CARD_KEYS,
  'CORS_ORIGINS',
  'JWT_AUDIENCE',
  'JWT_AUDIENCE_MOBILE',
];

const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
  }
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function applyEnv(overrides: Record<string, string | undefined>): void {
  for (const key of ENV_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries({ ...BASE_ENV, ...overrides })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

describe('AppConfigService — pagos con tarjeta', () => {
  it('aplica los valores por defecto de la tarifa y del hold', () => {
    applyEnv({});
    const config = new AppConfigService();

    expect(config.cardHoldTtlMs).toBe(20 * 60 * 1000);
    expect(config.cardFeeRates).toEqual({
      platformFeeRate: 0.0265,
      gatewayFeeRate: 0.0264,
      gatewayFixedFeeMinor: 690n,
      ivaRate: 0.19,
    });
    expect(config.cardPaymentsEnabled).toBe(false);
    expect(config.davipayConfig).toBeNull();
  });

  it('arranca con el gateway apagado aunque falten las llaves', () => {
    applyEnv({ DAVIPAY_ENABLED: 'false' });
    const config = new AppConfigService();

    expect(config.davipayConfig).toBeNull();
    expect(config.cardPaymentsEnabled).toBe(false);
  });

  it('expone la configuración completa cuando hay llaves', () => {
    applyEnv({
      DAVIPAY_ENABLED: 'true',
      DAVIPAY_TEST_MODE: 'false',
      DAVIPAY_USE_MOCK: 'true',
      DAVIPAY_PUBLIC_KEY: 'pub',
      DAVIPAY_PRIVATE_KEY: 'priv',
      DAVIPAY_CUSTOMER_ID: 'customer',
      DAVIPAY_P_KEY: 'pkey',
      DAVIPAY_BASE_URL: GATEWAY_BASE_URL_WITH_SLASH,
      DAVIPAY_CHECKOUT_SCRIPT_URL: GATEWAY_CHECKOUT_SCRIPT_URL,
      DAVIPAY_REJECT_INTERNATIONAL: 'true',
      DAVIPAY_INTL_SURCHARGE_RATE: '0.008',
      CARD_HOLD_TTL_MINUTES: '15',
    });
    const config = new AppConfigService();

    expect(config.cardPaymentsEnabled).toBe(true);
    expect(config.davipayUseMock).toBe(true);
    expect(config.cardHoldTtlMs).toBe(15 * 60 * 1000);
    expect(config.davipayConfig).toEqual({
      baseUrl: GATEWAY_BASE_URL,
      checkoutScriptUrl: GATEWAY_CHECKOUT_SCRIPT_URL,
      validationBaseUrl: null,
      publicKey: 'pub',
      privateKey: 'priv',
      customerId: 'customer',
      pKey: 'pkey',
      testMode: false,
      rejectInternational: true,
      internationalSurchargeRate: 0.008,
    });
  });

  it('normaliza la base de validación del proveedor', () => {
    applyEnv({
      DAVIPAY_ENABLED: 'true',
      DAVIPAY_PUBLIC_KEY: 'pub',
      DAVIPAY_PRIVATE_KEY: 'priv',
      DAVIPAY_CUSTOMER_ID: 'customer',
      DAVIPAY_P_KEY: 'pkey',
      DAVIPAY_BASE_URL: GATEWAY_BASE_URL,
      DAVIPAY_CHECKOUT_SCRIPT_URL: GATEWAY_CHECKOUT_SCRIPT_URL,
      DAVIPAY_VALIDATION_BASE_URL: VALIDATION_BASE_URL_WITH_SLASH,
    });

    expect(new AppConfigService().davipayConfig?.validationBaseUrl).toBe(
      VALIDATION_BASE_URL,
    );
  });

  it('sin base de validación el modo real queda sin autenticación configurada', () => {
    applyEnv({
      DAVIPAY_ENABLED: 'true',
      DAVIPAY_PUBLIC_KEY: 'pub',
      DAVIPAY_PRIVATE_KEY: 'priv',
      DAVIPAY_CUSTOMER_ID: 'customer',
      DAVIPAY_P_KEY: 'pkey',
      DAVIPAY_BASE_URL: GATEWAY_BASE_URL,
      DAVIPAY_CHECKOUT_SCRIPT_URL: GATEWAY_CHECKOUT_SCRIPT_URL,
      DAVIPAY_VALIDATION_BASE_URL: undefined,
    });

    expect(new AppConfigService().davipayConfig?.validationBaseUrl).toBeNull();
  });

  it('construye la URL pública de la API sin doble barra', () => {
    applyEnv({ API_PUBLIC_URL: TEST_API_URL, API_PREFIX: 'api/v1' });
    const config = new AppConfigService();

    expect(config.apiPublicUrl).toBe(TEST_API_PUBLIC_URL);
  });
});

describe('AppConfigService — CORS y audiencias', () => {
  it('devuelve solo orígenes exactos, normalizados y sin duplicados', () => {
    applyEnv({
      CORS_ORIGINS:
        CORS_NORMALIZED_LIST,
      WEB_APP_URL: LOCAL_WEB_APP_URL,
    });

    const config = new AppConfigService();

    expect(config.corsOrigins).toEqual([
      APP_ORIGIN,
      LOCAL_WEB_APP_URL,
      ADMIN_ORIGIN_WITH_PORT,
    ]);
    expect(config.corsOrigins).not.toContain('*');
  });

  it('añade el origen del front aunque no esté en CORS_ORIGINS', () => {
    applyEnv({
      CORS_ORIGINS: ADMIN_ORIGIN,
      WEB_APP_URL: PORTAL_WEB_APP_URL,
    });

    const config = new AppConfigService();

    expect(config.corsOrigins).toEqual([
      ADMIN_ORIGIN,
      PORTAL_WEB_APP_URL,
    ]);
  });

  it('falla al arrancar con un comodín en CORS_ORIGINS', () => {
    applyEnv({ CORS_ORIGINS: '*' });

    expect(() => new AppConfigService()).toThrow(/CORS_ORIGINS/);
  });

  it('falla al arrancar con una ruta como origen', () => {
    applyEnv({ CORS_ORIGINS: APP_ORIGIN_LOGIN_URL });

    expect(() => new AppConfigService()).toThrow(/CORS_ORIGINS/);
  });

  it('falla al arrancar sin orígenes del front', () => {
    applyEnv({ CORS_ORIGINS: ' , ' });

    expect(() => new AppConfigService()).toThrow(/CORS_ORIGINS/);
  });

  it('exige audiencias distintas para portal y móvil', () => {
    applyEnv({ JWT_AUDIENCE: 'reservas', JWT_AUDIENCE_MOBILE: 'reservas' });

    expect(() => new AppConfigService()).toThrow(/JWT_AUDIENCE_MOBILE/);
  });

  it('expone la audiencia que corresponde a cada cliente', () => {
    applyEnv({
      JWT_AUDIENCE: 'portal-aud',
      JWT_AUDIENCE_MOBILE: 'mobile-aud',
    });

    const config = new AppConfigService();

    expect(config.jwtAudience).toBe('portal-aud');
    expect(config.jwtMobileAudience).toBe('mobile-aud');
    expect(config.jwtAudiences).toEqual(['portal-aud', 'mobile-aud']);
    expect(config.jwtAudienceFor('web')).toBe('portal-aud');
    expect(config.jwtAudienceFor('mobile')).toBe('mobile-aud');
  });
});
