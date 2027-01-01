import { envSchema } from '@/config/env';
import { APP_TEST_HASH_URL, CDN_IMAGE_URL, CDN_INSECURE_IMAGE_URL, CDN_INSECURE_URL, CDN_PUBLIC_BASE_URL, CORS_ORIGINS_LIST, EPAYCO_BASE_URL, EPAYCO_CHECKOUT_SCRIPT_URL, EPAYCO_INSECURE_BASE_URL, EPAYCO_INSECURE_CHECKOUT_SCRIPT_URL, EPAYCO_INSECURE_VALIDATION_URL, EPAYCO_VALIDATION_EMPTY_QUERY_HASH_URL, EPAYCO_VALIDATION_EMPTY_QUERY_URL, EPAYCO_VALIDATION_FRAGMENT_URL, EPAYCO_VALIDATION_HASH_URL, EPAYCO_VALIDATION_PATH_URL, EPAYCO_VALIDATION_QUERY_URL, EPAYCO_VALIDATION_SLASH_HASH_URL, EPAYCO_VALIDATION_URL, LOCAL_GATEWAY_DEBUG_URL, LOCAL_R2_URL, MAIL_FROM, PORTAL_PUBLIC_URL, R2_ENDPOINT, R2_ENDPOINT_WITH_FRAGMENT, R2_ENDPOINT_WITH_PATH, R2_ENDPOINT_WITH_QUERY, WILDCARD_ORIGIN } from './mocks/config-fixtures';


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
      DAVIPAY_BASE_URL: EPAYCO_INSECURE_BASE_URL,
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
      DAVIPAY_CHECKOUT_SCRIPT_URL: EPAYCO_INSECURE_CHECKOUT_SCRIPT_URL,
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
    expect(parse({ DAVIPAY_BASE_URL: LOCAL_GATEWAY_DEBUG_URL }).success).toBe(true);
    expect(
      parse({
        ...credentials,
        DAVIPAY_BASE_URL: EPAYCO_BASE_URL,
        DAVIPAY_CHECKOUT_SCRIPT_URL: EPAYCO_CHECKOUT_SCRIPT_URL,
      }).success,
    ).toBe(true);
  });

  it('exige un origen https puro para la validación de la pasarela', () => {
    for (const DAVIPAY_VALIDATION_BASE_URL of [
      EPAYCO_INSECURE_VALIDATION_URL,
      EPAYCO_VALIDATION_PATH_URL,
      EPAYCO_VALIDATION_QUERY_URL,
      EPAYCO_VALIDATION_FRAGMENT_URL,
      'secure.epayco.co',
      // Delimitadores vacíos: `new URL` los deja en `search`/`hash` vacíos y
      // el valor crudo los arrastra al path de la petición de validación.
      EPAYCO_VALIDATION_EMPTY_QUERY_URL,
      EPAYCO_VALIDATION_SLASH_HASH_URL,
      EPAYCO_VALIDATION_HASH_URL,
      EPAYCO_VALIDATION_EMPTY_QUERY_HASH_URL,
    ]) {
      expect(parse({ DAVIPAY_VALIDATION_BASE_URL }).success).toBe(false);
    }

    // Vacía significa "no configurada": sin pasarela habilitada es válida; con
    // la pasarela en modo real el arranque la exige (ver la prueba siguiente).
    expect(parse({ DAVIPAY_VALIDATION_BASE_URL: '' }).success).toBe(true);
    expect(
      parse({ DAVIPAY_VALIDATION_BASE_URL: EPAYCO_VALIDATION_URL }).success,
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
      DAVIPAY_BASE_URL: EPAYCO_BASE_URL,
      DAVIPAY_CHECKOUT_SCRIPT_URL: EPAYCO_CHECKOUT_SCRIPT_URL,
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
        DAVIPAY_VALIDATION_BASE_URL: EPAYCO_VALIDATION_URL,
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
      MAIL_FROM: MAIL_FROM,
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
      const insecure = parse({ [key]: CDN_INSECURE_IMAGE_URL });
      expect(insecure.success).toBe(false);
      if (!insecure.success) {
        expect(
          insecure.error.issues.some((issue) => issue.path[0] === key),
        ).toBe(true);
      }

      const secure = parse({ [key]: CDN_IMAGE_URL });
      expect(secure.success).toBe(true);
    }
  });

  it('acepta varios orígenes exactos del front', () => {
    expect(
      parse({
        CORS_ORIGINS: CORS_ORIGINS_LIST,
      }).success,
    ).toBe(true);
  });

  it('rechaza comodines en CORS_ORIGINS', () => {
    for (const value of ['*', WILDCARD_ORIGIN, APP_TEST_HASH_URL]) {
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
      R2_PUBLIC_BASE_URL: CDN_PUBLIC_BASE_URL,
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
      R2_PUBLIC_BASE_URL: CDN_PUBLIC_BASE_URL,
    });
    expect(complete.success).toBe(true);
  });

  it('exige que el endpoint del almacenamiento sea solo el origen', () => {
    const storage = {
      R2_ACCOUNT_ID: 'acct',
      R2_BUCKET: 'media',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
      R2_PUBLIC_BASE_URL: CDN_PUBLIC_BASE_URL,
    };

    for (const R2_ENDPOINT of [
      R2_ENDPOINT_WITH_PATH,
      R2_ENDPOINT_WITH_QUERY,
      R2_ENDPOINT_WITH_FRAGMENT,
      LOCAL_R2_URL,
    ]) {
      expect(parse({ ...storage, R2_ENDPOINT }).success).toBe(false);
    }

    expect(
      parse({
        ...storage,
        R2_ENDPOINT: R2_ENDPOINT,
      }).success,
    ).toBe(true);
  });

  it('acota la vida de la URL firmada y el tamaño máximo de imagen', () => {
    const storage = {
      R2_ACCOUNT_ID: 'acct',
      R2_BUCKET: 'media',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
      R2_PUBLIC_BASE_URL: CDN_PUBLIC_BASE_URL,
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
      parse({ ...storage, R2_PUBLIC_BASE_URL: CDN_INSECURE_URL })
        .success,
    ).toBe(false);
  });

  it('valida la base del portal y trata la cadena vacía como no configurada', () => {
    const configured = parse({ PORTAL_PUBLIC_URL: PORTAL_PUBLIC_URL });
    expect(configured.success).toBe(true);
    if (configured.success) {
      expect(configured.data.PORTAL_PUBLIC_URL).toBe(
        PORTAL_PUBLIC_URL,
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

  it('exige credenciales completas para enviar códigos por WhatsApp', () => {
    const enabled = {
      WHATSAPP_ENABLED: 'true',
      WHATSAPP_PHONE_NUMBER_ID: '123456',
      WHATSAPP_ACCESS_TOKEN: 'token',
    };

    const missing = parse({ WHATSAPP_ENABLED: 'true' });
    expect(missing.success).toBe(false);
    if (!missing.success) {
      expect(
        missing.error.issues.some(
          (issue) => issue.path[0] === 'WHATSAPP_PHONE_NUMBER_ID',
        ),
      ).toBe(true);
    }

    expect(
      parse({ ...enabled, WHATSAPP_API_BASE_URL: 'http://graph.facebook.test/v20.0' })
        .success,
    ).toBe(false);
    expect(parse(enabled).success).toBe(true);

    // Apagado por defecto: sin credenciales la API arranca igual.
    const off = parse();
    expect(off.success).toBe(true);
    if (off.success) {
      expect(off.data.WHATSAPP_ENABLED).toBe(false);
      expect(off.data.WHATSAPP_CODE_TTL_MINUTES).toBe(15);
      expect(off.data.WHATSAPP_CODE_MAX_ATTEMPTS).toBe(5);
      expect(off.data.WHATSAPP_TEMPLATE_HAS_BUTTON).toBe(false);
      expect(off.data.WHATSAPP_PHONE_CODE_MAX).toBe(5);
      expect(off.data.WHATSAPP_PHONE_CODE_WINDOW_MINUTES).toBe(60);
      expect(off.data.WHATSAPP_PHONE_FAILURE_MAX).toBe(10);
      expect(off.data.WHATSAPP_PHONE_FAILURE_WINDOW_MINUTES).toBe(15);
    }
  });

  it('exige la plantilla de WhatsApp en producción con WhatsApp encendido', () => {
    const production = {
      NODE_ENV: 'production',
      COOKIE_SECURE: 'true',
      SMTP_HOST: 'smtp.example.test',
      MAIL_FROM,
      WHATSAPP_ENABLED: 'true',
      WHATSAPP_PHONE_NUMBER_ID: '123456',
      WHATSAPP_ACCESS_TOKEN: 'token',
    };

    const withoutTemplate = parse(production);
    expect(withoutTemplate.success).toBe(false);
    if (!withoutTemplate.success) {
      expect(
        withoutTemplate.error.issues.some(
          (issue) => issue.path[0] === 'WHATSAPP_TEMPLATE_NAME',
        ),
      ).toBe(true);
    }

    // En desarrollo el texto libre sigue permitido.
    expect(
      parse({
        WHATSAPP_ENABLED: 'true',
        WHATSAPP_PHONE_NUMBER_ID: '123456',
        WHATSAPP_ACCESS_TOKEN: 'token',
      }).success,
    ).toBe(true);

    expect(
      parse({ ...production, WHATSAPP_TEMPLATE_NAME: 'codigo_acceso' }).success,
    ).toBe(true);
  });

  it('la plantilla con botón exige nombre de plantilla', () => {
    const buttonWithoutTemplate = parse({
      WHATSAPP_TEMPLATE_HAS_BUTTON: 'true',
    });
    expect(buttonWithoutTemplate.success).toBe(false);
    if (!buttonWithoutTemplate.success) {
      expect(
        buttonWithoutTemplate.error.issues.some(
          (issue) => issue.path[0] === 'WHATSAPP_TEMPLATE_HAS_BUTTON',
        ),
      ).toBe(true);
    }

    expect(
      parse({
        WHATSAPP_TEMPLATE_NAME: 'codigo_acceso',
        WHATSAPP_TEMPLATE_HAS_BUTTON: 'true',
      }).success,
    ).toBe(true);
  });

  it('acota los topes por celular del acceso por WhatsApp', () => {
    expect(parse({ WHATSAPP_PHONE_CODE_MAX: '0' }).success).toBe(false);
    expect(parse({ WHATSAPP_PHONE_CODE_MAX: '51' }).success).toBe(false);
    expect(parse({ WHATSAPP_PHONE_CODE_WINDOW_MINUTES: '0' }).success).toBe(false);
    expect(parse({ WHATSAPP_PHONE_CODE_WINDOW_MINUTES: '1441' }).success).toBe(false);
    expect(parse({ WHATSAPP_PHONE_FAILURE_MAX: '0' }).success).toBe(false);
    expect(parse({ WHATSAPP_PHONE_FAILURE_MAX: '51' }).success).toBe(false);
    expect(parse({ WHATSAPP_PHONE_FAILURE_WINDOW_MINUTES: '0' }).success).toBe(false);
    expect(parse({ WHATSAPP_PHONE_FAILURE_WINDOW_MINUTES: '1441' }).success).toBe(
      false,
    );
  });

  it('acota la vigencia y los intentos del código de WhatsApp', () => {
    expect(parse({ WHATSAPP_CODE_TTL_MINUTES: '0' }).success).toBe(false);
    expect(parse({ WHATSAPP_CODE_TTL_MINUTES: '61' }).success).toBe(false);
    expect(parse({ WHATSAPP_CODE_MAX_ATTEMPTS: '0' }).success).toBe(false);
    expect(parse({ WHATSAPP_CODE_MAX_ATTEMPTS: '11' }).success).toBe(false);
  });

  it('la plantilla de Marketing exige WhatsApp encendido', () => {
    const withoutWhatsapp = parse({
      WHATSAPP_MARKETING_TEMPLATE_NAME: 'promocion',
    });
    expect(withoutWhatsapp.success).toBe(false);
    if (!withoutWhatsapp.success) {
      expect(
        withoutWhatsapp.error.issues.some(
          (issue) => issue.path[0] === 'WHATSAPP_MARKETING_TEMPLATE_NAME',
        ),
      ).toBe(true);
    }

    const enabled = parse({
      WHATSAPP_ENABLED: 'true',
      WHATSAPP_PHONE_NUMBER_ID: '123456',
      WHATSAPP_ACCESS_TOKEN: 'token',
      WHATSAPP_MARKETING_TEMPLATE_NAME: 'promocion',
    });
    expect(enabled.success).toBe(true);
    if (enabled.success) {
      expect(enabled.data.WHATSAPP_MARKETING_TEMPLATE_LANGUAGE).toBe('es');
      expect(enabled.data.MARKETING_MAX_RECIPIENTS).toBe(200);
      expect(enabled.data.MARKETING_SEND_CONCURRENCY).toBe(5);
    }
  });

  it('acota el tope y la concurrencia del envío de Marketing', () => {
    expect(parse({ MARKETING_MAX_RECIPIENTS: '0' }).success).toBe(false);
    expect(parse({ MARKETING_MAX_RECIPIENTS: '5001' }).success).toBe(false);
    expect(parse({ MARKETING_SEND_CONCURRENCY: '0' }).success).toBe(false);
    expect(parse({ MARKETING_SEND_CONCURRENCY: '21' }).success).toBe(false);
    expect(
      parse({ WHATSAPP_MARKETING_TEMPLATE_LANGUAGE: 'español' }).success,
    ).toBe(false);
  });
});