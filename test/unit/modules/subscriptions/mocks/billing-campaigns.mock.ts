import {
  CAMPAIGN_ID,
  CURRENCY,
  DAY_MS,
  MINUTE_MS,
  SUBSCRIPTION_ID,
} from './subscription-fixtures';

/** Campañas del Maestro y cupones de recuperación. */

export const CAMPAIGN_NOW = new Date('2027-01-10T12:00:00.000Z');
export const CAMPAIGN_DUE = new Date('2027-02-01T00:00:00.000Z');
export const CAMPAIGN_PAST = new Date('2027-01-01T00:00:00.000Z');
export const CAMPAIGN_FUTURE = new Date('2027-03-01T00:00:00.000Z');

/** Cupón de ejemplo: 10 % sobre el plan Básico mensual. */
export const CAMPAIGN_CODE = 'SAVE10';
export const CAMPAIGN_PERCENT = 10;
export const CAMPAIGN_MAX_USES = 10;
export const BASIC_DISCOUNTED_MINOR = 44_910n;
export const PREMIUM_DISCOUNTED_MINOR = 89_910n;

export function campaignRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CAMPAIGN_ID,
    code: CAMPAIGN_CODE,
    planId: 'basic',
    percent: CAMPAIGN_PERCENT,
    maxUses: CAMPAIGN_MAX_USES,
    minimumPaid: 0,
    recoveredOnly: false,
    periodicity: null,
    showOnRecovery: false,
    startsAt: CAMPAIGN_PAST,
    endsAt: CAMPAIGN_FUTURE,
    _count: { redemptions: 0 },
    ...overrides,
  };
}

export function campaignSubscriptionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SUBSCRIPTION_ID,
    currentPeriodEnd: CAMPAIGN_DUE,
    status: 'active',
    cancelAtPeriodEnd: false,
    currency: CURRENCY,
    periodicity: 'monthly',
    planId: 'basic',
    pendingPlanId: null,
    pendingPlanEffectiveAt: null,
    ...overrides,
  };
}

export function campaignDto(overrides: Record<string, unknown> = {}) {
  return {
    code: CAMPAIGN_CODE.toLowerCase(),
    planId: 'basic',
    percent: CAMPAIGN_PERCENT,
    maxUses: CAMPAIGN_MAX_USES,
    minimumPaid: 0,
    recoveredOnly: false,
    startsAt: CAMPAIGN_PAST.toISOString(),
    endsAt: CAMPAIGN_FUTURE.toISOString(),
    ...overrides,
  };
}

/** Fechas abiertas respecto al reloj real para las pruebas de reserva. */
const REAL_NOW = Date.now();
export const OPEN_STARTS = new Date(REAL_NOW - MINUTE_MS);
export const OPEN_ENDS = new Date(REAL_NOW + DAY_MS);
export const OPEN_DUE = new Date(REAL_NOW + 30 * DAY_MS);
export const CLOSED_ENDS = new Date(REAL_NOW - MINUTE_MS);
export const PAST_DUE = new Date(REAL_NOW - MINUTE_MS);
export const LATER_ENDS = new Date(REAL_NOW + 2 * DAY_MS);

export function openCampaign(overrides: Record<string, unknown> = {}) {
  return campaignRow({ startsAt: OPEN_STARTS, endsAt: OPEN_ENDS, ...overrides });
}

export function openSubscription(overrides: Record<string, unknown> = {}) {
  return campaignSubscriptionRow({ currentPeriodEnd: OPEN_DUE, ...overrides });
}
