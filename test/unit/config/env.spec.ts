import { envSchema } from '@/config/env';

const base = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://reservas:***@127.0.0.1:5432/reservas_test',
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

  it('exige https en las URLs de la pasarela cuando hay credenciales', () => {
    const credentials = {
      DAVIPAY_PUBLIC_KEY: 'pub',
      DAVIPAY_PRIVATE_KEY: 'priv',
      DAVIPAY_CUSTOMER_ID: 'customer',
      DAVIPAY_P_KEY: 'pkey',
    };

    const insecureBase = parse({
      ...credentials,
      DAVIPAY_BASE_URL: 'http://apify.epayco.co',
    });
    expect(insecureBase.success).toBe(false);
    if (!insecureBase.success) {
      expect(
        insecureBase.error.issues.some(
          (issue) => issue.path[0] === 'DAVIPAY_BASE_URL',
        ),
      ).toBe(true);
    }

    const insecureScript = parse({
      ...credentials,
      DAVIPAY_CHECKOUT_SCRIPT_URL: 'http://checkout.epayco.co/checkout-v2.js',
    });
    expect(insecureScript.success).toBe(false);
    if (!insecureScript.success) {
      expect(
        insecureScript.error.issues.some(
          (issue) => issue.path[0] === 'DAVIPAY_CHECKOUT_SCRIPT_URL',
        ),
      ).toBe(true);
    }

    // Sin credenciales no se envía nada: la URL por defecto es válida.
    expect(parse({ DAVIPAY_BASE_URL: 'http://127.0.0.1:9999' }).success).toBe(true);
    expect(
      parse({
        ...credentials,
        DAVIPAY_BASE_URL: 'https://apify.epayco.co',
        DAVIPAY_CHECKOUT_SCRIPT_URL: 'https://checkout.epayco.co/checkout-v2.js',
      }).success,
    ).toBe(true);
  });

  it('exige un origen https puro para la validación de la pasarela', () => {
    for (const DAVIPAY_VALIDATION_BASE_URL of [
      'http://secure.epayco.co',
      'https://secure.epayco.co/validation',
      'https://secure.epayco.co?ref=1',
      'https://secure.epayco.co#frag',
      'secure.epayco.co',
      // Delimitadores vacíos: `new URL` los deja en `search`/`hash` vacíos y
      // el valor crudo los arrastra al path de la petición de validación.
      'https://secure.epayco.co?',
      'https://secure.epayco.co/#',
      'https://secure.epayco.co#',
      'https://secure.epayco.co?#',
    ]) {
      expect(parse({ DAVIPAY_VALIDATION_BASE_URL }).success).toBe(false);
    }

    // Vacía significa "no configurada": sin pasarela habilitada es válida; con
    // la pasarela en modo real el arranque la exige (ver la prueba siguiente).
    expect(parse({ DAVIPAY_VALIDATION_BASE_URL: '' }).success).toBe(true);
    expect(
      parse({ DAVIPAY_VALIDATION_BASE_URL: 'https://secure.epayco.co' }).success,
    ).toBe(true);
  });

  it('exige la base de validación para cobrar en modo real', () => {
    const live = {
      DAVIPAY_ENABLED: 'true',
      DAVIPAY_TEST_MODE: 'false',
      DAVIPAY_USE_MOCK: 'false',
      DAVIPAY_PUBLIC_KEY: 'pub',
      DAVIPAY_PRIVATE_KEY: 'priv',
      DAVIPAY_CUSTOMER_ID: 'customer',
      DAVIPAY_P_KEY: 'pkey',
      DAVIPAY_BASE_URL: 'https://apify.epayco.co',
      DAVIPAY_CHECKOUT_SCRIPT_URL: 'https://checkout.epayco.co/checkout-v2.js',
    };

    const missing = parse(live);
    expect(missing.success).toBe(false);
    if (!missing.success) {
      expect(
        missing.error.issues.some(
          (issue) => issue.path[0] === 'DAVIPAY_VALIDATION_BASE_URL',
        ),
      ).toBe(true);
    }

    // Desarrollo y e2e locales siguen arrancando sin ella: no hay dinero real.
    expect(parse({ ...live, DAVIPAY_TEST_MODE: 'true' }).success).toBe(true);
    expect(parse({ ...live, DAVIPAY_USE_MOCK: 'true' }).success).toBe(true);
    expect(
      parse({
        ...live,
        DAVIPAY_VALIDATION_BASE_URL: 'https://secure.epayco.co',
      }).success,
    ).toBe(true);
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

  it('exige que el endpoint del almacenamiento sea solo el origen', () => {
    const storage = {
      R2_ACCOUNT_ID: 'acct',
      R2_BUCKET: 'media',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
      R2_PUBLIC_BASE_URL: 'https://cdn.example.com',
    };

    for (const R2_ENDPOINT of [
      'https://acct.r2.cloudflarestorage.com/bucket',
      'https://acct.r2.cloudflarestorage.com?x=1',
      'https://acct.r2.cloudflarestorage.com#frag',
      'http://acct.r2.cloudflarestorage.com',
    ]) {
      expect(parse({ ...storage, R2_ENDPOINT }).success).toBe(false);
    }

    expect(
      parse({
        ...storage,
        R2_ENDPOINT: 'https://acct.r2.cloudflarestorage.com',
      }).success,
    ).toBe(true);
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