import type {
  SubscriptionChargeStatus,
  SubscriptionPeriodStatus,
} from '@prisma/client';
import type {
  Periodicity,
  PlanId,
  PlanLimits,
} from './plan-catalog';

/** Estado expuesto: `none` cuando la sede nunca contrató. */
export type SubscriptionViewStatus =
  | 'none'
  | 'pending_payment'
  | 'active'
  | 'paused'
  | 'expired';

export interface PlanPriceView {
  monthly: string;
  quarterly: string;
  yearly: string;
}

export interface PlanView {
  id: PlanId;
  name: string;
  tier: number;
  /** `null` en Free: no se contrata. */
  prices: PlanPriceView | null;
  limits: PlanLimits;
}

export interface PlanCatalogView {
  currency: string;
  periodicities: readonly Periodicity[];
  plans: PlanView[];
}

export interface SubscriptionPeriodView {
  id: string;
  startsAt: string;
  endsAt: string;
  dueAt: string;
  amountMinor: string;
  currency: string;
  status: SubscriptionPeriodStatus;
  paidAt: string | null;
}

export interface SubscriptionChargeView {
  id: string;
  reference: string;
  status: SubscriptionChargeStatus;
  amountMinor: string;
  currency: string;
  providerStatus: string | null;
  createdAt: string;
  confirmedAt: string | null;
}

export interface ConsentStateView {
  granted: boolean;
  grantedAt: string | null;
  revokedAt: string | null;
}

export interface SubscriptionView {
  establishmentId: string;
  /** `none` when the venue never subscribed. */
  status: SubscriptionViewStatus;
  planId: PlanId;
  planName: string;
  /** Plan usable today: Free unless the subscription is active. */
  effectivePlanId: PlanId;
  effectivePlanName: string;
  effectiveLimits: PlanLimits;
  periodicity: Periodicity | null;
  priceMinor: string | null;
  currency: string;
  currentPeriod: { startsAt: string; endsAt: string } | null;
  nextChargeAt: string | null;
  autoRenew: boolean;
  cancelAtPeriodEnd: boolean;
  autoChargeConsent: ConsentStateView;
  pendingChange: { planId: string; effectiveAt: string } | null;
  consents: {
    storedReference: ConsentStateView;
    maskedCardData: ConsentStateView;
  };
  periods: SubscriptionPeriodView[];
  latestCharge: SubscriptionChargeView | null;
}

export interface UpgradeQuoteView {
  id: string;
  fromPlanId: string;
  toPlanId: string;
  amountMinor: string;
  currency: string;
  remainingDays: number;
  periodStart: string;
  periodEnd: string;
  expiresAt: string;
}

export interface DailyBillingSummary {
  evaluated: number;
  charged: number;
  skipped: number;
  expired: number;
  withoutSession: number;
}

export interface SubscriptionConfirmationResult {
  reference: string;
  chargeStatus: SubscriptionChargeStatus;
  subscriptionStatus: SubscriptionViewStatus;
  appliedPlanId: PlanId;
  alreadyProcessed: boolean;
}

export interface SubscriptionCheckoutView {
  subscriptionId: string;
  chargeId: string;
  reference: string;
  amountMinor: string;
  currency: string;
  checkout: {
    sessionId: string;
    checkoutScriptUrl: string;
    testMode: boolean;
  };
}
