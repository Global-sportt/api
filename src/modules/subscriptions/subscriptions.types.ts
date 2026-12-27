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
  /** Prestaciones del plan: capacidad encendida y texto visible. */
  benefits: Array<{ capability: string; label: string }>;
}

export interface PlanCatalogView {
  currency: string;
  periodicities: readonly Periodicity[];
  plans: PlanView[];
}

export interface SubscriptionPeriodView {
  transferStatus?: string | null;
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
  awaitingVerification: boolean;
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
  timezone?: string;
  usage?: {spaces:number;monthlyBookings:number};
  hasSuspensionHistory?:boolean;
  transferDestination?:string;
  couponAmountMinor?:string;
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
  graceEndsAt: string | null;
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
  /** Sesiones creadas, nunca pagos confirmados. */
  charged: number;
  paused: number;
  errors: number;
  skipped: number;
  expired: number;
  withoutSession: number;
}

/** `dryRun` evaluates the whole due set and writes nothing, not even periods. */
export interface DailyBillingOptions {
  dryRun?: boolean;
}

export interface SubscriptionConfirmationResult {
  reference: string;
  chargeStatus: SubscriptionChargeStatus;
  subscriptionStatus: SubscriptionViewStatus;
  appliedPlanId: PlanId;
  alreadyProcessed: boolean;
}

/**
 * Oferta de plan del catálogo público (`GET /public/plans`).
 *
 * Misma forma que `GET /subscriptions/plans` en lo público: identificador,
 * nombre visible y precios por periodicidad. Se omiten los datos internos
 * (`tier`, `limits`) y se añaden las prestaciones públicas del plan
 * (`benefits`), que salen de `plan_benefits`.
 */
export interface PublicPlanOffer {
  id: string;
  name: string;
  /** Precio por periodicidad en unidad mínima; `null` en el plan Free. */
  prices: PlanPriceView | null;
  /** Prestaciones públicas: capacidad encendida y texto visible. */
  benefits: Array<{ capability: string; label: string }>;
}

/**
 * Catálogo comercial anónimo que consume el sitio (`m3af`).
 *
 * Mismo sobre que `GET /subscriptions/plans` (`currency`, `periodicities`,
 * `plans`) sin datos internos ni de la sede: no incluye `tier`, `limits`,
 * establecimientos ni suscripciones. Solo publica la oferta activa del
 * catálogo comercial (los planes que este CU sabe vender y que existen en la
 * base); un plan creado a mano sin precio no se inventa.
 */
export interface PublicPlanCatalogView {
  currency: string;
  periodicities: readonly Periodicity[];
  plans: PublicPlanOffer[];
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
