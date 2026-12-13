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

  it('exige las cinco piezas del almacenamiento o ninguna', () => {
    const partial = parse({
      R2_ACCOUNT_ID: 'acct',
      R2_BUCKET: 'media',
      R2_ACCESS_KEY_ID: 'key',
      R2_PUBLIC_BASE_URL: 'https://cdn.example.com',
    });
    expect(partial.success).toBe(false);
    if (!partial.success) {
      expect(
        partial.error.issues.some(
          (issue) => issue.path[0] === 'R2_SECRET_ACCESS_KEY',
        ),
      ).toBe(true);
    }

    const complete = parse({
      R2_ACCOUNT_ID: 'acct',
      R2_BUCKET: 'media',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
      R2_PUBLIC_BASE_URL: 'https://cdn.example.com',
    });
    expect(complete.success).toBe(true);
  });

  it('acota la vida de la URL firmada y el tamaño máximo de imagen', () => {
    const storage = {
      R2_ACCOUNT_ID: 'acct',
      R2_BUCKET: 'media',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
      R2_PUBLIC_BASE_URL: 'https://cdn.example.com',
    };

    expect(parse({ ...storage, R2_UPLOAD_URL_TTL_SECONDS: '30' }).success).toBe(
      false,
    );
    expect(parse({ ...storage, R2_UPLOAD_URL_TTL_SECONDS: '901' }).success).toBe(
      false,
    );
    expect(parse({ ...storage, R2_UPLOAD_URL_TTL_SECONDS: '900' }).success).toBe(
      true,
    );
    expect(parse({ ...storage, R2_MAX_IMAGE_BYTES: '99' }).success).toBe(false);
    expect(
      parse({ ...storage, R2_PUBLIC_BASE_URL: 'http://cdn.example.com' })
        .success,
    ).toBe(false);
  });

  it('valida la base del portal y trata la cadena vacía como no configurada', () => {
    const configured = parse({ PORTAL_PUBLIC_URL: 'https://globalsport.com' });
    expect(configured.success).toBe(true);
    if (configured.success) {
      expect(configured.data.PORTAL_PUBLIC_URL).toBe(
        'https://globalsport.com',
      );
    }

    const blank = parse({ PORTAL_PUBLIC_URL: '' });
    expect(blank.success).toBe(true);
    if (blank.success) {
      expect(blank.data.PORTAL_PUBLIC_URL).toBeUndefined();
    }

    const invalid = parse({ PORTAL_PUBLIC_URL: 'globalsport.com' });
    expect(invalid.success).toBe(false);
    if (!invalid.success) {
      expect(
        invalid.error.issues.some(
          (issue) => issue.path[0] === 'PORTAL_PUBLIC_URL',
        ),
      ).toBe(true);
    }
  });
});
