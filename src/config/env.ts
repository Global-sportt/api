import { z } from 'zod';
import { parseOriginList } from '@/common/http/request-origin';

const booleanFromEnv = z.preprocess((value) => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    return ['true', '1', 'yes', 'on'].includes(value.trim().toLowerCase());
  }
  return value;
}, z.boolean());

const optionalBooleanFromEnv = z.preprocess((value) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    return ['true', '1', 'yes', 'on'].includes(value.trim().toLowerCase());
  }
  return value;
}, z.boolean().optional());

const optionalString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().optional(),
);

const optionalUrl = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().url().optional(),
);

/**
 * Recursos que se incrustan en correos de autenticación: solo https, para que
 * un intermediario no pueda observar ni sustituir la imagen.
 */
const optionalHttpsUrl = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z
    .string()
    .url()
    .refine((value) => /^https:\/\//i.test(value), {
      message: 'debe servirse por https',
    })
    .optional(),
);

/**
 * Origen https puro: sin ruta, query ni fragmento. El consumidor construye la
 * ruta sobre él (claves del almacenamiento, validación de la pasarela), así que
 * cualquier sufijo configurado apuntaría a otro sitio. Se rechaza al arrancar.
 */
const optionalHttpsOrigin = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z
    .string()
    .url()
    .refine(isBareHttpsOrigin, {
      message:
        'debe ser una URL https sin query, fragmento ni ruta (solo el origen)',
    })
    .optional(),
);

function isBareHttpsOrigin(value: string): boolean {
  // `?` o `#` vacíos al final (`https://host?`, `https://host/#`) dejan
  // `url.search`/`url.hash` en cadena vacía, así que el parseo no los ve, pero
  // el valor crudo sí los lleva: se concatena al path de la petición de
  // validación y el proveedor responde 404. Se rechaza el delimitador mismo,
  // no solo su contenido.
  if (/[?#]/.test(value)) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return false;
    if (url.search || url.hash) return false;
    return url.pathname === '' || url.pathname === '/';
  } catch {
    return false;
  }
}

/** Moneda ISO 4217 en mayúsculas (p. ej. COP). */
const currencyCode = z
  .string()
  .regex(/^[A-Z]{3}$/, 'debe ser un código ISO 4217 en mayúsculas');

/** Zona horaria IANA que `Intl` reconozca (p. ej. America/Bogota). */
const timeZoneName = z.string().refine(
  (value) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  },
  { message: 'debe ser una zona horaria IANA válida' },
);

const localeCode = z
  .string()
  .regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'debe ser un locale válido, por ejemplo es-CO');

const priceMinor = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/**
 * Configuración comercial y operativa de suscripciones.
 *
 * Vive en su propio esquema para que el módulo pueda leerla sin exigir el resto
 * del entorno (tests unitarios) y para que `envSchema` la valide al arrancar.
 * Los valores por defecto son los de producto; cambiarlos es solo .env.
 */
export const subscriptionEnvFields = {
  SUBSCRIPTIONS_CURRENCY: currencyCode.default('COP'),
  SUBSCRIPTIONS_LOCALE: localeCode.default('es-CO'),
  SUBSCRIPTIONS_TIMEZONE: timeZoneName.default('America/Bogota'),
  SUBSCRIPTIONS_GRACE_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  SUBSCRIPTIONS_RETRY_INTERVAL_HOURS: z.coerce
    .number()
    .int()
    .min(1)
    .max(168)
    .default(24),
  SUBSCRIPTIONS_RESERVATION_LEASE_MINUTES: z.coerce
    .number()
    .int()
    .min(1)
    .max(120)
    .default(15),
  SUBSCRIPTIONS_QUOTE_TTL_MINUTES: z.coerce.number().int().min(1).max(1440).default(30),
  SUBSCRIPTIONS_PAGE_SIZE: z.coerce.number().int().min(1).max(200).default(50),
  SUBSCRIPTIONS_LIST_LIMIT: z.coerce.number().int().min(1).max(500).default(100),
  SUBSCRIPTIONS_RECOVERY_OFFER_LIMIT: z.coerce.number().int().min(1).max(20).default(5),
  SUBSCRIPTIONS_RECONCILIATION_STALE_HOURS: z.coerce
    .number()
    .int()
    .min(1)
    .max(168)
    .default(24),
  SUBSCRIPTIONS_NOTICE_LOOKAHEAD_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  SUBSCRIPTIONS_PLAN_FREE_MAX_SPACES: z.coerce.number().int().min(0).default(1),
  SUBSCRIPTIONS_PLAN_FREE_MONTHLY_BOOKINGS: z.coerce.number().int().min(0).default(50),
  SUBSCRIPTIONS_PLAN_BASIC_MAX_SPACES: z.coerce.number().int().min(0).default(3),
  SUBSCRIPTIONS_PLAN_BASIC_MONTHLY_BOOKINGS: z.coerce.number().int().min(0).default(500),
  SUBSCRIPTIONS_PLAN_BASIC_MONTHLY_PRICE: priceMinor.default(49_900),
  SUBSCRIPTIONS_PLAN_BASIC_QUARTERLY_PRICE: priceMinor.default(134_730),
  SUBSCRIPTIONS_PLAN_BASIC_YEARLY_PRICE: priceMinor.default(479_040),
  SUBSCRIPTIONS_PLAN_PREMIUM_MAX_SPACES: z.coerce.number().int().min(0).default(10),
  SUBSCRIPTIONS_PLAN_PREMIUM_MONTHLY_BOOKINGS: z.coerce.number().int().min(0).default(5_000),
  SUBSCRIPTIONS_PLAN_PREMIUM_MONTHLY_PRICE: priceMinor.default(99_900),
  SUBSCRIPTIONS_PLAN_PREMIUM_QUARTERLY_PRICE: priceMinor.default(269_730),
  SUBSCRIPTIONS_PLAN_PREMIUM_YEARLY_PRICE: priceMinor.default(959_040),
  SUBSCRIPTIONS_TRANSFER_DESTINATION: z.string().trim().max(200).optional(),
  SUBSCRIPTIONS_EMAIL_ENABLED: optionalBooleanFromEnv,
  SUBSCRIPTIONS_MAX_RETRIES: z.coerce.number().int().min(0).max(6).default(6),
  SUBSCRIPTIONS_SCHEDULER_ENABLED: optionalBooleanFromEnv,
} as const;

export const subscriptionEnvSchema = z.object(subscriptionEnvFields);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    API_PREFIX: z.string().min(1).default('api/v1'),
    API_PUBLIC_URL: z.string().url().default('http://localhost:3000'),
    WEB_APP_URL: z.string().url().default('http://localhost:5173'),
    // Base del portal público (FAQ y pago de reserva) para los enlaces de los
    // correos. Vacía en el despliegue actual: el portal se sirve desde
    // WEB_APP_URL, así que la var solo hace falta si el sitio sale a otro host.
    PORTAL_PUBLIC_URL: optionalUrl,
    CORS_ORIGINS: z.string().default('http://localhost:5173'),
    TRUST_PROXY: booleanFromEnv.default(false),
    ENABLE_DOCS: booleanFromEnv.default(false),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    DATABASE_URL: z.string().min(1, 'DATABASE_URL es obligatoria'),

    JWT_ACCESS_SECRET: z
      .string()
      .min(32, 'JWT_ACCESS_SECRET debe tener al menos 32 caracteres'),
    JWT_ISSUER: z.string().min(1).default('reservas-api'),
    /** Audiencia de los tokens del portal web. */
    JWT_AUDIENCE: z.string().min(1).default('reservas-web'),
    /**
     * Audiencia propia de la app móvil. Separada a propósito: un token del
     * portal no es un token de la app ni al revés, y la identidad del cliente
     * se verifica con la firma, nunca con una cabecera que el llamante declare.
     */
    JWT_AUDIENCE_MOBILE: z.string().min(1).default('reservas-mobile'),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    SESSION_ABSOLUTE_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(90),
    PII_HASH_SECRET: z
      .string()
      .min(16, 'PII_HASH_SECRET debe tener al menos 16 caracteres'),

    COOKIE_SECURE: optionalBooleanFromEnv,
    COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
    COOKIE_DOMAIN: optionalString,
    AUTH_DEV_EXPOSE_TOKENS: booleanFromEnv.default(false),

    GOOGLE_CLIENT_ID: optionalString,
    GOOGLE_CLIENT_SECRET: optionalString,
    GOOGLE_REDIRECT_URI: optionalUrl,

    SMTP_HOST: optionalString,
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_SECURE: booleanFromEnv.default(false),
    SMTP_USER: optionalString,
    SMTP_PASS: optionalString,
    MAIL_FROM: optionalString,
    MAIL_LOGO_URL: optionalHttpsUrl,
    MAIL_HERO_URL: optionalHttpsUrl,

    // Captación de sedes: buzón de negocio que recibe el formulario público
    // `/unete`. Vive solo en el servidor; el cliente nunca elige destinatario.
    // Si falta, el endpoint responde 503 en vez de confirmar un envío que no
    // ocurrió.
    LEADS_NOTIFY_TO: optionalString,
    // Versión del aviso de tratamiento vigente. El cliente envía la suya en
    // `consentVersion`; una distinta se rechaza (400).
    LEADS_CONSENT_VERSION: z
      .string()
      .regex(
        /^\d+\.\d+(\.\d+)?$/,
        'debe tener formato de versión, por ejemplo 0.1',
      )
      .default('0.1'),

    // Card holds never exceed eight minutes. Clamp legacy deployment values
    // rather than breaking startup when an existing environment still says 20.
    CARD_HOLD_TTL_MINUTES: z.coerce.number().int().min(5).max(60)
      .default(8).transform((minutes) => Math.min(minutes, 8)),

    // Fee schedule. Everything here is configuration: the platform fee, the
    // gateway commission and its fixed part, the IVA applied to that commission
    // and the international surcharge the gateway publishes.
    PLATFORM_FEE_RATE: z.coerce.number().min(0).max(1).default(0.0265),
    DAVIPAY_FEE_RATE: z.coerce.number().min(0).max(1).default(0.0264),
    // Fixed gateway fee in the smallest unit of the account currency: 690 COP
    // is 690, not 69,000, because COP has no decimals in circulation.
    DAVIPAY_FIXED_FEE_MINOR: z.coerce
      .number()
      .int()
      .min(0)
      .default(690),
    DAVIPAY_IVA_RATE: z.coerce.number().min(0).max(1).default(0.19),
    // International cards add this on top. It is not part of the total because
    // the amount is fixed when the session is created, before the customer
    // picks a card; it stays configurable for a later adjustment.
    DAVIPAY_INTL_SURCHARGE_RATE: z.coerce
      .number()
      .min(0)
      .max(1)
      .default(0.008),
    // While the surcharge is not charged, international cards lose money on
    // every sale; this switch rejects them instead.
    DAVIPAY_REJECT_INTERNATIONAL: booleanFromEnv.default(false),

    ...subscriptionEnvFields,
    DAVIPAY_ENABLED: booleanFromEnv.default(false),
    // Creates sessions locally instead of calling the provider. Used by the e2e
    // suite: the signing and parsing logic is still the real one, only the HTTP
    // call is skipped, so tests never depend on the sandbox.
    DAVIPAY_USE_MOCK: booleanFromEnv.default(false),
    DAVIPAY_TEST_MODE: booleanFromEnv.default(true),
    DAVIPAY_BASE_URL: z.string().url().default('https://apify.epayco.co'),
    DAVIPAY_CHECKOUT_SCRIPT_URL: z
      .string()
      .url()
      .default('https://checkout.epayco.co/checkout-v2.js'),
    DAVIPAY_PUBLIC_KEY: optionalString,
    DAVIPAY_PRIVATE_KEY: optionalString,
    DAVIPAY_CUSTOMER_ID: optionalString,
    DAVIPAY_P_KEY: optionalString,
    // Base https del endpoint de validación (`GET /validation/v1/reference/{ref}`).
    // La firma del webhook NO cubre `x_response` ni `x_id_invoice`: solo este
    // registro, que devuelve el proveedor, autentica el resultado. Sin ella, en
    // modo real no se autentica nada y el webhook responde 502 reintentable
    // dejando el cobro como estaba (nunca se cae al host del webhook).
    DAVIPAY_VALIDATION_BASE_URL: optionalHttpsOrigin,

    // Object storage (Cloudflare R2, API compatible con S3). La API sólo firma
    // URLs de carga: no crea buckets ni habla con el proveedor.
    R2_ACCOUNT_ID: optionalString,
    R2_BUCKET: optionalString,
    R2_ACCESS_KEY_ID: optionalString,
    R2_SECRET_ACCESS_KEY: optionalString,
    R2_PUBLIC_BASE_URL: optionalHttpsUrl,
    R2_ENDPOINT: optionalHttpsOrigin,
    R2_UPLOAD_URL_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(900)
      .default(300),
    R2_MAX_IMAGE_BYTES: z.coerce
      .number()
      .int()
      .min(1024)
      .max(20 * 1024 * 1024)
      .default(5 * 1024 * 1024),
    R2_ALLOWED_CONTENT_TYPES: z
      .string()
      .default('image/jpeg,image/png,image/webp'),

    // Acceso con código de un solo uso por WhatsApp (Cloud API). Sin
    // WHATSAPP_ENABLED no sale ningún mensaje: en desarrollo se registra una
    // vista previa y, en producción, `POST /auth/whatsapp/code` responde 202
    // igual que siempre y el fallo queda en el log como
    // `whatsapp_login_delivery_failed` (el usuario no recibe código).
    WHATSAPP_ENABLED: booleanFromEnv.default(false),
    WHATSAPP_API_BASE_URL: z
      .string()
      .url()
      .default('https://graph.facebook.com/v20.0'),
    WHATSAPP_PHONE_NUMBER_ID: optionalString,
    WHATSAPP_ACCESS_TOKEN: optionalString,
    // Plantilla aprobada para mensajes iniciados por la empresa. Sin ella se
    // envía texto libre, válido solo dentro de una ventana de servicio abierta.
    WHATSAPP_TEMPLATE_NAME: optionalString,
    WHATSAPP_TEMPLATE_LANGUAGE: z
      .string()
      .regex(/^[a-z]{2}(_[A-Z]{2})?$/, 'debe ser un idioma de WhatsApp, por ejemplo es')
      .default('es'),
    WHATSAPP_TIMEOUT_MS: z.coerce.number().int().min(500).max(15_000).default(5000),
    // Vigencia del código de acceso. Quince minutos por defecto.
    WHATSAPP_CODE_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(15),
    // Intentos fallidos permitidos antes de exigir un código nuevo.
    WHATSAPP_CODE_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
    // La plantilla aprobada puede traer botón de copiar o autocompletar el
    // código: con esto encendido el código también viaja en el componente
    // `button` (sub_type url, index 0).
    WHATSAPP_TEMPLATE_HAS_BUTTON: booleanFromEnv.default(false),
    // Límites por celular del canal de WhatsApp: códigos emitidos en la ventana
    // y verificaciones fallidas antes de responder 429.
    WHATSAPP_PHONE_CODE_MAX: z.coerce.number().int().min(1).max(50).default(5),
    WHATSAPP_PHONE_CODE_WINDOW_MINUTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(1440)
      .default(60),
    WHATSAPP_PHONE_FAILURE_MAX: z.coerce.number().int().min(1).max(50).default(10),
    WHATSAPP_PHONE_FAILURE_WINDOW_MINUTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(1440)
      .default(15),

    // Plantilla aprobada por WhatsApp para las campañas de Marketing: cabecera
    // de imagen (banner) y cuerpo con `{{1}}` = título y `{{2}}` = mensaje.
    WHATSAPP_MARKETING_TEMPLATE_NAME: optionalString,
    WHATSAPP_MARKETING_TEMPLATE_LANGUAGE: z
      .string()
      .regex(/^[a-z]{2}(_[A-Z]{2})?$/, 'debe ser un idioma de WhatsApp, por ejemplo es')
      .default('es'),
    // Tope de destinatarios por envío y llamadas simultáneas a la Cloud API.
    MARKETING_MAX_RECIPIENTS: z.coerce.number().int().min(1).max(5000).default(200),
    MARKETING_SEND_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(5),

    // Geocoding (ADR-001). `mapbox` is the only implemented provider; `none`
    // disables the feature without a key. The secret never leaves the server.
    GEOCODING_PROVIDER: z.enum(['mapbox', 'none']).default('mapbox'),
    GEOCODING_API_KEY: optionalString,
    GEOCODING_TIMEOUT_MS: z.coerce.number().int().min(500).max(10_000).default(3000),
    GEOCODING_COUNTRY: z
      .string()
      .regex(/^[a-z]{2}$/, 'debe ser un código ISO 3166-1 alpha-2 en minúsculas')
      .default('co'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && env.AUTH_DEV_EXPOSE_TOKENS) {
      ctx.addIssue({
        code: 'custom',
        path: ['AUTH_DEV_EXPOSE_TOKENS'],
        message: 'no puede estar activo en producción',
      });
    }

    if (env.NODE_ENV === 'production' && !env.SMTP_HOST) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMTP_HOST'],
        message: 'es obligatorio en producción para verificar correos',
      });
    }

    if (env.NODE_ENV === 'production' && !env.MAIL_FROM) {
      ctx.addIssue({
        code: 'custom',
        path: ['MAIL_FROM'],
        message: 'es obligatorio en producción',
      });
    }

    const leadRecipients = (env.LEADS_NOTIFY_TO ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter((value) => value.length > 0);

    if (
      leadRecipients.some(
        (value) => !/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(value),
      )
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['LEADS_NOTIFY_TO'],
        message: 'debe contener correos separados por coma',
      });
    }

    // Las credenciales de la pasarela viajan en cada petición (Basic en
    // `/login`, Bearer en las demás) y el script de checkout lo carga el
    // navegador del cliente: con claves configuradas, ninguna de las dos URLs
    // puede ir en claro.
    const hasGatewayCredentials = Boolean(
      env.DAVIPAY_PUBLIC_KEY && env.DAVIPAY_PRIVATE_KEY,
    );
    if (hasGatewayCredentials) {
      const gatewayUrls = [
        'DAVIPAY_BASE_URL',
        'DAVIPAY_CHECKOUT_SCRIPT_URL',
      ] as const;
      for (const key of gatewayUrls) {
        if (!/^https:\/\//i.test(env[key])) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message:
              'debe servirse por https cuando hay credenciales de la pasarela',
          });
        }
      }
    }

    const hasGoogleCredentials = Boolean(
      env.GOOGLE_CLIENT_ID || env.GOOGLE_CLIENT_SECRET,
    );
    if (
      hasGoogleCredentials &&
      (!env.GOOGLE_CLIENT_ID ||
        !env.GOOGLE_CLIENT_SECRET ||
        !env.GOOGLE_REDIRECT_URI)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['GOOGLE_CLIENT_ID'],
        message:
          'Google OAuth requiere GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET y GOOGLE_REDIRECT_URI',
      });
    }

    if (env.REFRESH_TOKEN_TTL_DAYS > env.SESSION_ABSOLUTE_TTL_DAYS) {
      ctx.addIssue({
        code: 'custom',
        path: ['REFRESH_TOKEN_TTL_DAYS'],
        message: 'no puede superar SESSION_ABSOLUTE_TTL_DAYS',
      });
    }

    // CORS: solo orígenes exactos del front. Un comodín, un patrón de
    // subdominio, una ruta o un `Origin: null` dejan de ser configuración
    // válida aquí, no en tiempo de petición.
    const cors = parseOriginList(env.CORS_ORIGINS);
    if (cors.invalid.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ORIGINS'],
        message: `solo admite orígenes exactos (https://host[:puerto]); no válidos: ${cors.invalid.join(', ')}`,
      });
    }
    if (cors.origins.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ORIGINS'],
        message: 'debe declarar al menos un origen exacto del front',
      });
    }

    if (env.JWT_AUDIENCE_MOBILE === env.JWT_AUDIENCE) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_AUDIENCE_MOBILE'],
        message: 'debe ser distinta de JWT_AUDIENCE (portal y móvil separados)',
      });
    }

    if (
      env.COOKIE_SAME_SITE === 'none' &&
      env.NODE_ENV === 'production' &&
      env.COOKIE_SECURE === false
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SAME_SITE'],
        message: 'SameSite=None requiere COOKIE_SECURE=true',
      });
    }

    if (env.NODE_ENV === 'production' && env.COOKIE_SECURE === false) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'debe ser true en producción',
      });
    }

    // The gateway needs both key pairs: the API pair to create the session and
    // the customer id + P_KEY to validate the webhook signature. Half a
    // configuration is worse than none, so it fails at boot.
    if (env.DAVIPAY_ENABLED) {
      const requiredKeys = [
        'DAVIPAY_PUBLIC_KEY',
        'DAVIPAY_PRIVATE_KEY',
        'DAVIPAY_CUSTOMER_ID',
        'DAVIPAY_P_KEY',
      ] as const;
      for (const key of requiredKeys) {
        if (!env[key]) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'es obligatoria cuando DAVIPAY_ENABLED=true',
          });
        }
      }

      if (env.NODE_ENV === 'production' && env.DAVIPAY_TEST_MODE) {
        ctx.addIssue({
          code: 'custom',
          path: ['DAVIPAY_TEST_MODE'],
          message: 'no puede estar activo en producción',
        });
      }

      // Un cobro real sin base de validación abre un checkout que el webhook no
      // puede autenticar: el cliente paga y la reserva, la inscripción o el
      // plan no se confirman. El arranque lo rechaza. El modo de pruebas y el
      // doble determinista (`DAVIPAY_USE_MOCK`) quedan permitidos para
      // desarrollo y e2e locales, donde no hay dinero real.
      if (
        !env.DAVIPAY_VALIDATION_BASE_URL &&
        !env.DAVIPAY_TEST_MODE &&
        !env.DAVIPAY_USE_MOCK
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['DAVIPAY_VALIDATION_BASE_URL'],
          message:
            'es obligatoria cuando DAVIPAY_ENABLED=true en modo real (sin ella el webhook no puede autenticar el cobro)',
        });
      }
    }

    // WhatsApp: con el interruptor activo hacen falta credenciales completas.
    // Un envío a medias dejaría al usuario esperando un código que nunca sale.
    if (env.WHATSAPP_ENABLED) {
      for (const key of [
        'WHATSAPP_PHONE_NUMBER_ID',
        'WHATSAPP_ACCESS_TOKEN',
      ] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'es obligatoria cuando WHATSAPP_ENABLED=true',
          });
        }
      }
      if (!/^https:\/\//i.test(env.WHATSAPP_API_BASE_URL)) {
        ctx.addIssue({
          code: 'custom',
          path: ['WHATSAPP_API_BASE_URL'],
          message: 'debe servirse por https cuando WHATSAPP_ENABLED=true',
        });
      }
      // En producción no hay ventana de servicio abierta: sin plantilla
      // aprobada el mensaje no se entrega y el usuario espera un código que
      // nunca llega. En desarrollo se permite texto libre.
      if (env.NODE_ENV === 'production' && !env.WHATSAPP_TEMPLATE_NAME) {
        ctx.addIssue({
          code: 'custom',
          path: ['WHATSAPP_TEMPLATE_NAME'],
          message: 'es obligatoria en producción cuando WHATSAPP_ENABLED=true',
        });
      }
    }

    if (env.WHATSAPP_MARKETING_TEMPLATE_NAME && !env.WHATSAPP_ENABLED) {
      ctx.addIssue({
        code: 'custom',
        path: ['WHATSAPP_MARKETING_TEMPLATE_NAME'],
        message: 'requiere WHATSAPP_ENABLED=true',
      });
    }

    if (env.WHATSAPP_TEMPLATE_HAS_BUTTON && !env.WHATSAPP_TEMPLATE_NAME) {
      ctx.addIssue({
        code: 'custom',
        path: ['WHATSAPP_TEMPLATE_HAS_BUTTON'],
        message: 'requiere WHATSAPP_TEMPLATE_NAME',
      });
    }

    // Storage: una configuración a medias firmaría URLs inválidas o guardaría
    // URLs de un dominio que no se publica. O están las cinco piezas o ninguna.
    const r2Keys = [
      'R2_ACCOUNT_ID',
      'R2_BUCKET',
      'R2_ACCESS_KEY_ID',
      'R2_SECRET_ACCESS_KEY',
      'R2_PUBLIC_BASE_URL',
    ] as const;
    const hasStorage = r2Keys.some((key) => Boolean(env[key]));
    if (hasStorage) {
      for (const key of r2Keys) {
        if (!env[key]) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message:
              'es obligatoria cuando el almacenamiento de imágenes está configurado',
          });
        }
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Configuración inválida: ${issues}`);
  }
  return result.data;
}
