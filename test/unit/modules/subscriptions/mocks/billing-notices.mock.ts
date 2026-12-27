import {
  BASIC_MONTHLY_MINOR,
  CHARGE_REFERENCE,
  CHARGE_ROW_ID,
  CURRENCY,
  HOUR_MS,
  OWNER_EMAIL,
  PERIOD_ID,
  SUBSCRIPTION_ID,
  VENUE_ID,
  VENUE_NAME,
  WEB_APP_URL,
} from './subscription-fixtures';

/** Avisos de renovación, comprobantes y su envío. */

export const NOTICES_NOW = new Date('2027-01-09T12:00:00.000Z');
const NOTICES_CYCLE_END = new Date(NOTICES_NOW.getTime() + 12 * HOUR_MS);
const PREVIOUS_CYCLE_START = new Date('2026-12-01T00:00:00.000Z');
const PREVIOUS_CYCLE_END = new Date('2027-01-01T00:00:00.000Z');

export function noticeContract(overrides: Record<string, unknown> = {}) {
  return {
    id: SUBSCRIPTION_ID,
    establishmentId: VENUE_ID,
    status: 'active',
    currentPeriodEnd: NOTICES_CYCLE_END,
    pausedAt: null,
    coupons: [],
    planId: 'basic',
    pendingPlanId: null,
    pendingPlanEffectiveAt: null,
    cancelAtPeriodEnd: false,
    periodicity: 'monthly',
    currency: CURRENCY,
    priceMinor: BASIC_MONTHLY_MINOR,
    establishment: { name: VENUE_NAME },
    periods: [],
    charges: [],
    ...overrides,
  };
}

export function noticePeriod(overrides: Record<string, unknown> = {}) {
  return {
    id: PERIOD_ID,
    startsAt: NOTICES_CYCLE_END,
    status: 'pending',
    amountMinor: BASIC_MONTHLY_MINOR,
    currency: CURRENCY,
    ...overrides,
  };
}

export function billingReceipt(overrides: Record<string, unknown> = {}) {
  return {
    id: CHARGE_ROW_ID,
    reference: CHARGE_REFERENCE,
    amountMinor: BASIC_MONTHLY_MINOR,
    currency: CURRENCY,
    confirmedAt: NOTICES_NOW,
    period: { startsAt: PREVIOUS_CYCLE_START, endsAt: PREVIOUS_CYCLE_END },
    subscription: {
      id: SUBSCRIPTION_ID,
      establishmentId: VENUE_ID,
      establishment: { name: VENUE_NAME },
    },
    ...overrides,
  };
}

export const NOTICES_OWNERS = [{ userId: 'u1', user: { email: OWNER_EMAIL } }];

export const NOTICES_WEB_APP_URL = WEB_APP_URL;

/** Cupón reservado del 10 % sobre el plan Básico. */
export const COUPON_BASIC_MINOR = 44_910n;
/** Precio anterior del contrato, mayor al vigente. */
export const PREVIOUS_PRICE_MINOR = 60_000n;
