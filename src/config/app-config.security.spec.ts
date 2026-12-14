import { AppConfigService } from './app-config.service';

const BASE_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://user:***@127.0.0.1:5432/reservas_test',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
  PII_HASH_SECRET: 'y'.repeat(16),
  API_PUBLIC_URL: 'http://localhost:3000',
  API_PREFIX: 'api/v1',
  WEB_APP_URL: 'http://localhost:5173',
  CORS_ORIGINS: 'http://localhost:5173',
};

const saved: Record<string, string | undefined> = {};

function applyEnv(overrides: Record<string, string | undefined>): void {
  for (const key of Object.keys(saved)) delete process.env[key];
  for (const [key, value] of Object.entries({ ...BASE_ENV, ...overrides })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

describe('AppConfigService — CORS y audiencias', () => {
  beforeAll(() => {
    for (const key of [
      ...Object.keys(BASE_ENV),
      'JWT_AUDIENCE',
      'JWT_AUDIENCE_MOBILE',
    ]) {
      saved[key] = process.env[key];
    }
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('devuelve solo orígenes exactos, normalizados y sin duplicados', () => {
    applyEnv({
      CORS_ORIGINS:
        'https://APP.example.com/, http://localhost:5173, https://admin.example.com:8443',
      WEB_APP_URL: 'http://localhost:5173',
    });

    const config = new AppConfigService();

    expect(config.corsOrigins).toEqual([
      'https://app.example.com',
      'http://localhost:5173',
      'https://admin.example.com:8443',
    ]);
    expect(config.corsOrigins).not.toContain('*');
  });

  it('añade el origen del front aunque no esté en CORS_ORIGINS', () => {
    applyEnv({
      CORS_ORIGINS: 'https://admin.example.com',
      WEB_APP_URL: 'https://portal.example.com',
    });

    const config = new AppConfigService();

    expect(config.corsOrigins).toEqual([
      'https://admin.example.com',
      'https://portal.example.com',
    ]);
  });

  it('falla al arrancar con un comodín en CORS_ORIGINS', () => {
    applyEnv({ CORS_ORIGINS: '*' });

    expect(() => new AppConfigService()).toThrow(/CORS_ORIGINS/);
  });

  it('falla al arrancar con una ruta como origen', () => {
    applyEnv({ CORS_ORIGINS: 'https://app.example.com/login' });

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
