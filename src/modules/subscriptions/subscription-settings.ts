import { subscriptionEnvFields, subscriptionEnvSchema } from '@/config/env';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

export interface PlanPriceSettings {
  monthly: bigint;
  quarterly: bigint;
  yearly: bigint;
}

export interface PlanLimitSettings {
  maxSpaces: number;
  monthlyBookings: number;
}

export interface SubscriptionSettings {
  currency: string;
  locale: string;
  timezone: string;
  graceDays: number;
  graceMs: number;
  retryIntervalMs: number;
  reservationLeaseMs: number;
  quoteTtlMs: number;
  pageSize: number;
  listLimit: number;
  recoveryOfferLimit: number;
  reconciliationStaleMs: number;
  noticeLookaheadDays: number;
  plans: {
    free: PlanLimitSettings;
    basic: PlanLimitSettings & { prices: PlanPriceSettings };
    premium: PlanLimitSettings & { prices: PlanPriceSettings };
  };
}

const SETTING_KEYS = Object.keys(subscriptionEnvFields) as Array<
  keyof typeof subscriptionEnvFields
>;

let cached: { key: string; value: SubscriptionSettings } | null = null;

function envKey(raw: NodeJS.ProcessEnv): string {
  return SETTING_KEYS.map((name) => raw[name] ?? '').join('\u0000');
}

function toSettings(env: ReturnType<typeof subscriptionEnvSchema.parse>): SubscriptionSettings {
  return {
    currency: env.SUBSCRIPTIONS_CURRENCY,
    locale: env.SUBSCRIPTIONS_LOCALE,
    timezone: env.SUBSCRIPTIONS_TIMEZONE,
    graceDays: env.SUBSCRIPTIONS_GRACE_DAYS,
    graceMs: env.SUBSCRIPTIONS_GRACE_DAYS * 24 * HOUR_MS,
    retryIntervalMs: env.SUBSCRIPTIONS_RETRY_INTERVAL_HOURS * HOUR_MS,
    reservationLeaseMs: env.SUBSCRIPTIONS_RESERVATION_LEASE_MINUTES * MINUTE_MS,
    quoteTtlMs: env.SUBSCRIPTIONS_QUOTE_TTL_MINUTES * MINUTE_MS,
    pageSize: env.SUBSCRIPTIONS_PAGE_SIZE,
    listLimit: env.SUBSCRIPTIONS_LIST_LIMIT,
    recoveryOfferLimit: env.SUBSCRIPTIONS_RECOVERY_OFFER_LIMIT,
    reconciliationStaleMs: env.SUBSCRIPTIONS_RECONCILIATION_STALE_HOURS * HOUR_MS,
    noticeLookaheadDays: env.SUBSCRIPTIONS_NOTICE_LOOKAHEAD_DAYS,
    plans: {
      free: {
        maxSpaces: env.SUBSCRIPTIONS_PLAN_FREE_MAX_SPACES,
        monthlyBookings: env.SUBSCRIPTIONS_PLAN_FREE_MONTHLY_BOOKINGS,
      },
      basic: {
        maxSpaces: env.SUBSCRIPTIONS_PLAN_BASIC_MAX_SPACES,
        monthlyBookings: env.SUBSCRIPTIONS_PLAN_BASIC_MONTHLY_BOOKINGS,
        prices: {
          monthly: BigInt(env.SUBSCRIPTIONS_PLAN_BASIC_MONTHLY_PRICE),
          quarterly: BigInt(env.SUBSCRIPTIONS_PLAN_BASIC_QUARTERLY_PRICE),
          yearly: BigInt(env.SUBSCRIPTIONS_PLAN_BASIC_YEARLY_PRICE),
        },
      },
      premium: {
        maxSpaces: env.SUBSCRIPTIONS_PLAN_PREMIUM_MAX_SPACES,
        monthlyBookings: env.SUBSCRIPTIONS_PLAN_PREMIUM_MONTHLY_BOOKINGS,
        prices: {
          monthly: BigInt(env.SUBSCRIPTIONS_PLAN_PREMIUM_MONTHLY_PRICE),
          quarterly: BigInt(env.SUBSCRIPTIONS_PLAN_PREMIUM_QUARTERLY_PRICE),
          yearly: BigInt(env.SUBSCRIPTIONS_PLAN_PREMIUM_YEARLY_PRICE),
        },
      },
    },
  };
}

/**
 * Configuración comercial del módulo, leída de `.env`.
 *
 * El resultado se cachea por el valor crudo de las variables del bloque: en
 * producción se resuelve una vez y en los tests cambiar `process.env` entre
 * casos vuelve a leer sin reiniciar el módulo.
 */
export function subscriptionSettings(
  raw: NodeJS.ProcessEnv = process.env,
): SubscriptionSettings {
  const key = envKey(raw);
  if (cached?.key === key) return cached.value;
  const value = toSettings(subscriptionEnvSchema.parse(raw));
  cached = { key, value };
  return value;
}
