import type { Prisma } from '@prisma/client';
import {
  BASIC_MONTHLY_MINOR,
  CHARGE_ID,
  CHARGE_REFERENCE,
  CURRENCY,
  SUBSCRIPTION_ID,
  VENUE_NAME,
} from './subscription-fixtures';

/** Cartera, intentos y comisiones del panel del Maestro. */

export const BILLING_ADMIN_NOW = new Date('2027-01-15T12:00:00.000Z');
export const PERIOD_DUE_AT = new Date('2027-01-01T00:00:00.000Z');
/** Fin de ciclo vencido sobre el que se evalúan gracia y mora. */
export const PAST_CYCLE_END = new Date('2027-01-10T00:00:00.000Z');

export interface BillingListItem {
  id: string;
  planId: string;
  status: string;
  currentPeriodEnd: Date | null;
  currency: string;
  nextChargeAt: Date | null;
  establishment: { name: string };
  periods: Array<{ id: string; amountMinor: bigint; currency: string; dueAt: Date }>;
  events: Array<{ createdAt: Date; metadata: Prisma.JsonValue }>;
}

export function billingListItem(overrides: Partial<BillingListItem> = {}): BillingListItem {
  return {
    id: SUBSCRIPTION_ID,
    planId: 'basic',
    status: 'active',
    currentPeriodEnd: PERIOD_DUE_AT,
    currency: CURRENCY,
    nextChargeAt: PERIOD_DUE_AT,
    establishment: { name: VENUE_NAME },
    periods: [
      {
        id: 'period-1',
        amountMinor: BASIC_MONTHLY_MINOR,
        currency: CURRENCY,
        dueAt: PERIOD_DUE_AT,
      },
    ],
    events: [],
    ...overrides,
  };
}

export function adminChargeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CHARGE_ID,
    reference: CHARGE_REFERENCE,
    status: 'failed',
    attempt: 2,
    createdAt: BILLING_ADMIN_NOW,
    confirmedAt: null,
    amountMinor: BASIC_MONTHLY_MINOR,
    currency: CURRENCY,
    providerStatus: 'Rechazada',
    providerRef: null,
    providerTransactionId: null,
    statementFeeMinor: null,
    ...overrides,
  };
}

export const paidStatementCharge = {
  subscriptionId: SUBSCRIPTION_ID,
  currency: CURRENCY,
  amountMinor: BASIC_MONTHLY_MINOR,
  status: 'paid',
  statementFeeMinor: null,
};
