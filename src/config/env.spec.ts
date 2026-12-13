import { envSchema } from './env';

const base = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://reservas:reservas@127.0.0.1:5432/reservas_test',
  JWT_ACCESS_SECRET: 'x'.repeat(40),
  PII_HASH_SECRET: 'y'.repeat(24),
};

function parse(overrides: Record<string, unknown> = {}) {
  return envSchema.safeParse({ ...base, ...overrides });
}

describe('envSchema', () => {
  it('acepta una configuración mínima de desarrollo', () => {
    const result = parse();
    expect(result.success).toBe(true);
  });

  it('exige SMTP en producción', () => {
    const result = parse({
      NODE_ENV: 'production',
      COOKIE_SECURE: 'true',
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some((issue) => issue.path[0] === 'SMTP_HOST'),
      ).toBe(true);
    }
  });

  it('rechaza cookies inseguras en producción', () => {
    const result = parse({
      NODE_ENV: 'production',
      COOKIE_SECURE: 'false',
      SMTP_HOST: 'smtp.example.com',
      MAIL_FROM: 'no-reply@example.com',
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some((issue) => issue.path[0] === 'COOKIE_SECURE'),
      ).toBe(true);
    }
  });

  it('rechaza credenciales Google incompletas', () => {
    const result = parse({ GOOGLE_CLIENT_ID: 'client-id' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some((issue) => issue.path[0] === 'GOOGLE_CLIENT_ID'),
      ).toBe(true);
    }
  });

  it('rechaza una ventana de refresh mayor que la absoluta', () => {
    const result = parse({
      REFRESH_TOKEN_TTL_DAYS: '60',
      SESSION_ABSOLUTE_TTL_DAYS: '30',
    });
    expect(result.success).toBe(false);
  });

  it('rechaza URLs de marca inválidas para los correos', () => {
    const result = parse({ MAIL_LOGO_URL: 'no-es-una-url' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some((issue) => issue.path[0] === 'MAIL_LOGO_URL'),
      ).toBe(true);
    }
  });

  it('exige https en las imágenes de marca de los correos', () => {
    for (const key of ['MAIL_LOGO_URL', 'MAIL_HERO_URL'] as const) {
      const insecure = parse({ [key]: 'http://cdn.example.com/imagen.png' });
      expect(insecure.success).toBe(false);
      if (!insecure.success) {
        expect(
          insecure.error.issues.some((issue) => issue.path[0] === key),
        ).toBe(true);
      }

      const secure = parse({ [key]: 'https://cdn.example.com/imagen.png' });
      expect(secure.success).toBe(true);
    }
  });

  it('acepta varios orígenes exactos del front', () => {
    expect(
      parse({
        CORS_ORIGINS: 'https://app.example.com, https://admin.example.com:8443',
      }).success,
    ).toBe(true);
  });

  it('rechaza comodines en CORS_ORIGINS', () => {
    for (const value of ['*', 'https://*.example.com', 'https://app.test/#x']) {
      const result = parse({ CORS_ORIGINS: value });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(
          result.error.issues.some((issue) => issue.path[0] === 'CORS_ORIGINS'),
        ).toBe(true);
      }
    }
  });

  it('rechaza una lista de CORS vacía', () => {
    const result = parse({ CORS_ORIGINS: ' , ' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some((issue) => issue.path[0] === 'CORS_ORIGINS'),
      ).toBe(true);
    }
  });

  it('exige audiencias JWT distintas para portal y móvil', () => {
    const result = parse({
      JWT_AUDIENCE: 'reservas',
      JWT_AUDIENCE_MOBILE: 'reservas',
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some(
          (issue) => issue.path[0] === 'JWT_AUDIENCE_MOBILE',
        ),
      ).toBe(true);
    }
  });

  it('por defecto separa la audiencia móvil de la del portal', () => {
    const result = parse();
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.JWT_AUDIENCE).toBe('reservas-web');
      expect(result.data.JWT_AUDIENCE_MOBILE).toBe('reservas-mobile');
    }
  });
});
