import { Injectable } from '@nestjs/common';
import type { CardFeeRates } from '@/common/payments/card-totals';
import type { ClientType } from '@/common/types/client';
import {
  apiPublicUrlFor,
  cardFeeRatesFor,
  corsOriginsFor,
  davipayConfigFor,
  daysToMs,
  googleOAuthFor,
  minutesToMs,
  r2ConfigFor,
  smtpFor,
  whatsappConfigFor,
  type DavipayConfig,
  type GoogleOAuthConfig,
  type R2Config,
  type SmtpConfig,
  type WhatsAppConfig,
} from './app-config.blocks';
import { Env, validateEnv } from './env';

export type {
  DavipayConfig,
  GoogleOAuthConfig,
  R2Config,
  SmtpConfig,
  WhatsAppConfig,
} from './app-config.blocks';

/**
 * Typed view of the environment.
 *
 * The pass-through values are resolved once in the constructor; the blocks a
 * caller may not touch (gateway, storage, SMTP, OAuth) stay lazy so a disabled
 * block costs nothing and never fails a caller that does not read it.
 */
@Injectable()
export class AppConfigService {
  readonly env: Env;
  readonly isProduction: boolean;
  readonly isTest: boolean;
  readonly accessTokenTtlSeconds: number;
  readonly refreshTokenTtlMs: number;
  readonly sessionAbsoluteTtlMs: number;
  readonly jwtAudience: string;
  readonly jwtMobileAudience: string;
  readonly jwtAudiences: [string, ...string[]];
  readonly cookieSecure: boolean;
  readonly cookieSameSite: 'lax' | 'strict' | 'none';
  readonly docsEnabled: boolean;
  readonly cardHoldTtlMs: number;
  readonly davipayUseMock: boolean;
  readonly apiPublicUrl: string;
  /** Vigencia del código de acceso que se envía por WhatsApp. */
  readonly whatsappCodeTtlMs: number;

  constructor() {
    const env = validateEnv(process.env);
    this.env = env;
    this.isProduction = env.NODE_ENV === 'production';
    this.isTest = env.NODE_ENV === 'test';
    this.accessTokenTtlSeconds = env.ACCESS_TOKEN_TTL_SECONDS;
    this.refreshTokenTtlMs = daysToMs(env.REFRESH_TOKEN_TTL_DAYS);
    this.sessionAbsoluteTtlMs = daysToMs(env.SESSION_ABSOLUTE_TTL_DAYS);
    this.jwtAudience = env.JWT_AUDIENCE;
    this.jwtMobileAudience = env.JWT_AUDIENCE_MOBILE;
    this.jwtAudiences = [env.JWT_AUDIENCE, env.JWT_AUDIENCE_MOBILE];
    this.cookieSecure = env.COOKIE_SECURE ?? this.isProduction;
    this.cookieSameSite = env.COOKIE_SAME_SITE;
    this.docsEnabled = env.ENABLE_DOCS;
    this.cardHoldTtlMs = minutesToMs(env.CARD_HOLD_TTL_MINUTES);
    this.davipayUseMock = env.DAVIPAY_USE_MOCK;
    this.apiPublicUrl = apiPublicUrlFor(env);
    this.whatsappCodeTtlMs = minutesToMs(env.WHATSAPP_CODE_TTL_MINUTES);
  }

  get corsOrigins(): string[] {
    return corsOriginsFor(this.env);
  }

  /** Audiencia firmada según el cliente que resolvió el controlador. */
  jwtAudienceFor(client: ClientType): string {
    return client === 'mobile' ? this.jwtMobileAudience : this.jwtAudience;
  }

  get googleOAuth(): GoogleOAuthConfig | null {
    return googleOAuthFor(this.env);
  }

  get smtp(): SmtpConfig | null {
    return smtpFor(this.env);
  }

  /** Null cuando el envío por WhatsApp está apagado o incompleto. */
  get whatsapp(): WhatsAppConfig | null {
    return whatsappConfigFor(this.env);
  }

  /** Fee schedule used to solve the card total. */
  get cardFeeRates(): CardFeeRates {
    return cardFeeRatesFor(this.env);
  }

  /** Null when card payments are disabled or the keys are incomplete. */
  get davipayConfig(): DavipayConfig | null {
    return davipayConfigFor(this.env);
  }

  /** Card payments need the switch on and both key pairs configured. */
  get cardPaymentsEnabled(): boolean {
    return this.env.DAVIPAY_ENABLED && this.davipayConfig !== null;
  }

  get r2Config(): R2Config | null {
    return r2ConfigFor(this.env);
  }
}
