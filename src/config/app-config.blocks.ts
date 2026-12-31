import type { CardFeeRates } from '@/common/payments/card-totals';
import { normalizeOrigin, parseOriginList } from '@/common/http/request-origin';
import type { Env } from './env';

/** Gateway credentials and endpoints. Null when the gateway is disabled. */
export interface DavipayConfig {
  baseUrl: string;
  checkoutScriptUrl: string;
  /**
   * Base https del endpoint de validación del proveedor, o `null` si no se
   * configuró. Sin ella no se puede autenticar el resultado de un pago real.
   */
  validationBaseUrl: string | null;
  publicKey: string;
  privateKey: string;
  customerId: string;
  pKey: string;
  testMode: boolean;
  rejectInternational: boolean;
  internationalSurchargeRate: number;
}

/** Storage credentials and limits. Only the uploads service reads this. */
export interface R2Config {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl: string;
  uploadTtlSeconds: number;
  maxImageBytes: number;
  allowedContentTypes: string[];
}

/** Google OAuth client. Null when the block is incomplete. */
export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/** SMTP transport. Null when mail is disabled. */
export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

/** WhatsApp Cloud API. Null when the block is disabled or incomplete. */
export interface WhatsAppConfig {
  apiBaseUrl: string;
  phoneNumberId: string;
  accessToken: string;
  /** Plantilla aprobada para mensajes iniciados por la empresa, si existe. */
  templateName: string | null;
  templateLanguage: string;
  /** La plantilla trae botón OTP: el código viaja también en `button`. */
  templateHasButton: boolean;
  /** Plantilla aprobada de Marketing: cabecera de imagen y título + mensaje. */
  marketingTemplateName: string | null;
  marketingTemplateLanguage: string;
  timeoutMs: number;
}

export function daysToMs(days: number): number {
  return days * 24 * 60 * 60 * 1000;
}

export function minutesToMs(minutes: number): number {
  return minutes * 60 * 1000;
}

/**
 * Orígenes permitidos de CORS: la lista configurada más el origen del front,
 * exacto y normalizado. Nunca contiene comodines porque `enableCors` compara
 * origen por origen.
 */
export function corsOriginsFor(env: Env): string[] {
  const { origins, invalid } = parseOriginList(env.CORS_ORIGINS);
  if (invalid.length > 0) {
    // La validación de entorno ya lo impide; si llega aquí, falla cerrado.
    throw new Error(
      `CORS_ORIGINS solo admite orígenes exactos: ${invalid.join(', ')}`,
    );
  }

  const webOrigin = normalizeOrigin(env.WEB_APP_URL);
  const allowed = webOrigin ? [...origins, webOrigin] : origins;
  return Array.from(new Set(allowed));
}

export function googleOAuthFor(env: Env): GoogleOAuthConfig | null {
  if (
    !env.GOOGLE_CLIENT_ID ||
    !env.GOOGLE_CLIENT_SECRET ||
    !env.GOOGLE_REDIRECT_URI
  ) {
    return null;
  }

  return {
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    redirectUri: env.GOOGLE_REDIRECT_URI,
  };
}

export function smtpFor(env: Env): SmtpConfig | null {
  if (!env.SMTP_HOST || !env.MAIL_FROM) {
    return null;
  }

  return {
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    user: env.SMTP_USER,
    pass: env.SMTP_PASS,
    from: env.MAIL_FROM,
  };
}

/**
 * WhatsApp Cloud API. `null` si el envío está apagado o faltan credenciales;
 * el validador de entorno ya impide un bloque a medias con el interruptor
 * encendido.
 */
export function whatsappConfigFor(env: Env): WhatsAppConfig | null {
  if (
    !env.WHATSAPP_ENABLED ||
    !env.WHATSAPP_PHONE_NUMBER_ID ||
    !env.WHATSAPP_ACCESS_TOKEN
  ) {
    return null;
  }

  return {
    apiBaseUrl: env.WHATSAPP_API_BASE_URL.replace(/\/+$/, ''),
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
    accessToken: env.WHATSAPP_ACCESS_TOKEN,
    templateName: env.WHATSAPP_TEMPLATE_NAME ?? null,
    templateLanguage: env.WHATSAPP_TEMPLATE_LANGUAGE,
    templateHasButton: env.WHATSAPP_TEMPLATE_HAS_BUTTON,
    marketingTemplateName: env.WHATSAPP_MARKETING_TEMPLATE_NAME ?? null,
    marketingTemplateLanguage: env.WHATSAPP_MARKETING_TEMPLATE_LANGUAGE,
    timeoutMs: env.WHATSAPP_TIMEOUT_MS,
  };
}

/** Fee schedule used to solve the card total. */
export function cardFeeRatesFor(env: Env): CardFeeRates {
  return {
    platformFeeRate: env.PLATFORM_FEE_RATE,
    gatewayFeeRate: env.DAVIPAY_FEE_RATE,
    gatewayFixedFeeMinor: BigInt(env.DAVIPAY_FIXED_FEE_MINOR),
    ivaRate: env.DAVIPAY_IVA_RATE,
  };
}

/** Null when card payments are disabled or the keys are incomplete. */
export function davipayConfigFor(env: Env): DavipayConfig | null {
  const {
    DAVIPAY_BASE_URL,
    DAVIPAY_CHECKOUT_SCRIPT_URL,
    DAVIPAY_VALIDATION_BASE_URL,
    DAVIPAY_PUBLIC_KEY,
    DAVIPAY_PRIVATE_KEY,
    DAVIPAY_CUSTOMER_ID,
    DAVIPAY_P_KEY,
  } = env;

  if (
    !DAVIPAY_PUBLIC_KEY ||
    !DAVIPAY_PRIVATE_KEY ||
    !DAVIPAY_CUSTOMER_ID ||
    !DAVIPAY_P_KEY
  ) {
    return null;
  }

  return {
    baseUrl: DAVIPAY_BASE_URL.replace(/\/$/, ''),
    checkoutScriptUrl: DAVIPAY_CHECKOUT_SCRIPT_URL,
    validationBaseUrl: DAVIPAY_VALIDATION_BASE_URL
      ? DAVIPAY_VALIDATION_BASE_URL.replace(/\/$/, '')
      : null,
    publicKey: DAVIPAY_PUBLIC_KEY,
    privateKey: DAVIPAY_PRIVATE_KEY,
    customerId: DAVIPAY_CUSTOMER_ID,
    pKey: DAVIPAY_P_KEY,
    testMode: env.DAVIPAY_TEST_MODE,
    rejectInternational: env.DAVIPAY_REJECT_INTERNATIONAL,
    internationalSurchargeRate: env.DAVIPAY_INTL_SURCHARGE_RATE,
  };
}

/** Public base used to build the response and confirmation URLs. */
export function apiPublicUrlFor(env: Env): string {
  const base = env.API_PUBLIC_URL.replace(/\/$/, '');
  return `${base}/${env.API_PREFIX}`.replace(/\/$/, '');
}

/**
 * Storage configuration. `null` when the block is empty; the env validator
 * already rejects a partially filled block at boot.
 */
export function r2ConfigFor(env: Env): R2Config | null {
  const {
    R2_ACCOUNT_ID,
    R2_BUCKET,
    R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY,
    R2_PUBLIC_BASE_URL,
    R2_ENDPOINT,
  } = env;

  if (
    !R2_ACCOUNT_ID ||
    !R2_BUCKET ||
    !R2_ACCESS_KEY_ID ||
    !R2_SECRET_ACCESS_KEY ||
    !R2_PUBLIC_BASE_URL
  ) {
    return null;
  }

  return {
    endpoint: (
      R2_ENDPOINT ?? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`
    ).replace(/\/+$/, ''),
    bucket: R2_BUCKET,
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
    publicBaseUrl: R2_PUBLIC_BASE_URL.replace(/\/+$/, ''),
    uploadTtlSeconds: env.R2_UPLOAD_URL_TTL_SECONDS,
    maxImageBytes: env.R2_MAX_IMAGE_BYTES,
    allowedContentTypes: env.R2_ALLOWED_CONTENT_TYPES.split(',')
      .map((type) => type.trim().toLowerCase())
      .filter((type) => type.length > 0),
  };
}
