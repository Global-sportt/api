import {
  ACTOR_ID,
  BASIC_MONTHLY_MINOR,
  CHARGE_ID,
  CHARGE_REFERENCE,
  CURRENCY,
  SUBSCRIPTION_ID,
} from './subscription-fixtures';

/** Conciliación de referencias con la pasarela. */

export const RECONCILIATION_NOW = new Date('2027-01-05T00:00:00.000Z');
export const RECONCILIATION_ACTOR = ACTOR_ID;
export const RECONCILIATION_REFERENCE = 'ref-1';

export function reconciliationCharge(overrides: Record<string, unknown> = {}) {
  return {
    id: CHARGE_ID,
    reference: CHARGE_REFERENCE,
    providerRef: RECONCILIATION_REFERENCE,
    providerTransactionId: null,
    subscriptionId: SUBSCRIPTION_ID,
    amountMinor: BASIC_MONTHLY_MINOR,
    currency: CURRENCY,
    ...overrides,
  };
}

/** Respuesta de la pasarela para una referencia consultada. */
export function gatewayConfirmation(reference: string, overrides: Record<string, unknown> = {}) {
  return {
    reference,
    providerRef: RECONCILIATION_REFERENCE,
    providerTransactionId: 'tx-1',
    rawStatus: 'Aceptada',
    status: 'approved',
    amountMinor: BASIC_MONTHLY_MINOR,
    currency: CURRENCY,
    test: true,
    ...overrides,
  };
}
