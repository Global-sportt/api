import { Injectable } from '@nestjs/common';
import type { CardFeeRates } from '@/common/payments/card-totals';
import type { ClientType } from '@/common/types/client';
import { normalizeOrigin, parseOriginList } from '@/common/http/request-origin';
import { Env, validateEnv } from './env';

/** Gateway credentials and endpoints. Null when the gateway is disabled. */
export interface DavipayConfig {
  baseUrl: string;
  checkoutScriptUrl: string;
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

@Injectable()
export class AppConfigService {
  readonly env: Env;

  constructor() {
    this.env = validateEnv(process.env);
  }

  get isProduction(): boolean {
    return this.env.NODE_ENV === 'production';
  }

  get isTest(): boolean {
    return this.env.NODE_ENV === 'test';
  }

  get accessTokenTtlSeconds(): number {
    return this.env.ACCESS_TOKEN_TTL_SECONDS;
  }

  get refreshTokenTtlMs(): number {
    return this.env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
  }

  get sessionAbsoluteTtlMs(): number {
    return this.env.SESSION_ABSOLUTE_TTL_DAYS * 24 * 60 * 60 * 1000;
  }

  get corsOrigins(): string[] {
    const { origins, invalid } = parseOriginList(this.env.CORS_ORIGINS);
    if (invalid.length > 0) {
      // La validación de entorno ya lo impide; si llega aquí, falla cerrado.
      throw new Error(
        `CORS_ORIGINS solo admite orígenes exactos: ${invalid.join(', ')}`,
      );
    }

    // El origen del front se añade siempre, exacto y normalizado, y la lista
    // nunca contiene comodines: `enableCors` compara origen por origen.
    const webOrigin = normalizeOrigin(this.env.WEB_APP_URL);
    const allowed = webOrigin ? [...origins, webOrigin] : origins;
    return Array.from(new Set(allowed));
  }

  /** Audiencia firmada de los tokens del portal web. */
  get jwtAudience(): string {
    return this.env.JWT_AUDIENCE;
  }

  /** Audiencia firmada de los tokens de la app móvil. */
  get jwtMobileAudience(): string {
    return this.env.JWT_AUDIENCE_MOBILE;
  }

  /** Audiencias aceptadas al verificar; el valor recibido decide el cliente. */
  get jwtAudiences(): [string, ...string[]] {
    return [this.jwtAudience, this.jwtMobileAudience];
  }

  jwtAudienceFor(client: ClientType): string {
    return client === 'mobile' ? this.jwtMobileAudience : this.jwtAudience;
  }

  get cookieSecure(): boolean {
    return this.env.COOKIE_SECURE ?? this.isProduction;
  }

  get cookieSameSite(): 'lax' | 'strict' | 'none' {
    return this.env.COOKIE_SAME_SITE;
  }

  get docsEnabled(): boolean {
    return this.env.ENABLE_DOCS;
  }

  get googleOAuth():
    | {
        clientId: string;
        clientSecret: string;
        redirectUri: string;
      }
    | null {
    if (
      !this.env.GOOGLE_CLIENT_ID ||
      !this.env.GOOGLE_CLIENT_SECRET ||
      !this.env.GOOGLE_REDIRECT_URI
    ) {
      return null;
    }

    return {
      clientId: this.env.GOOGLE_CLIENT_ID,
      clientSecret: this.env.GOOGLE_CLIENT_SECRET,
      redirectUri: this.env.GOOGLE_REDIRECT_URI,
    };
  }

  get smtp():
    | {
        host: string;
        port: number;
        secure: boolean;
        user?: string;
        pass?: string;
        from: string;
      }
    | null {
    if (!this.env.SMTP_HOST || !this.env.MAIL_FROM) {
      return null;
    }

    return {
      host: this.env.SMTP_HOST,
      port: this.env.SMTP_PORT,
      secure: this.env.SMTP_SECURE,
      user: this.env.SMTP_USER,
      pass: this.env.SMTP_PASS,
      from: this.env.MAIL_FROM,
    };
  }

  /** How long a card booking keeps the slot while the customer pays. */
  get cardHoldTtlMs(): number {
    return this.env.CARD_HOLD_TTL_MINUTES * 60 * 1000;
  }

  /** Fee schedule used to solve the card total. */
  get cardFeeRates(): CardFeeRates {
    return {
      platformFeeRate: this.env.PLATFORM_FEE_RATE,
      gatewayFeeRate: this.env.DAVIPAY_FEE_RATE,
      gatewayFixedFeeMinor: BigInt(this.env.DAVIPAY_FIXED_FEE_MINOR),
      ivaRate: this.env.DAVIPAY_IVA_RATE,
    };
  }

  /** Null when card payments are disabled or the keys are incomplete. */
  get davipayConfig(): DavipayConfig | null {
    const {
      DAVIPAY_BASE_URL,
      DAVIPAY_CHECKOUT_SCRIPT_URL,
      DAVIPAY_PUBLIC_KEY,
      DAVIPAY_PRIVATE_KEY,
      DAVIPAY_CUSTOMER_ID,
      DAVIPAY_P_KEY,
    } = this.env;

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
      publicKey: DAVIPAY_PUBLIC_KEY,
      privateKey: DAVIPAY_PRIVATE_KEY,
      customerId: DAVIPAY_CUSTOMER_ID,
      pKey: DAVIPAY_P_KEY,
      testMode: this.env.DAVIPAY_TEST_MODE,
      rejectInternational: this.env.DAVIPAY_REJECT_INTERNATIONAL,
      internationalSurchargeRate: this.env.DAVIPAY_INTL_SURCHARGE_RATE,
    };
  }

  /** Card payments need the switch on and both key pairs configured. */
  get cardPaymentsEnabled(): boolean {
    return this.env.DAVIPAY_ENABLED && this.davipayConfig !== null;
  }

  /** The e2e suite creates sessions locally instead of calling the provider. */
  get davipayUseMock(): boolean {
    return this.env.DAVIPAY_USE_MOCK;
  }

  /** Public base used to build the response and confirmation URLs. */
  get apiPublicUrl(): string {
    const base = this.env.API_PUBLIC_URL.replace(/\/$/, '');
    return `${base}/${this.env.API_PREFIX}`.replace(/\/$/, '');
  }

  /**
   * Storage configuration. `null` when the block is empty; the env validator
   * already rejects a partially filled block at boot.
   */
  get r2Config(): R2Config | null {
    const {
      R2_ACCOUNT_ID,
      R2_BUCKET,
      R2_ACCESS_KEY_ID,
      R2_SECRET_ACCESS_KEY,
      R2_PUBLIC_BASE_URL,
      R2_ENDPOINT,
    } = this.env;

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
      uploadTtlSeconds: this.env.R2_UPLOAD_URL_TTL_SECONDS,
      maxImageBytes: this.env.R2_MAX_IMAGE_BYTES,
      allowedContentTypes: this.env.R2_ALLOWED_CONTENT_TYPES.split(',')
        .map((type) => type.trim().toLowerCase())
        .filter((type) => type.length > 0),
    };
  }
}
