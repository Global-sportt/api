import {
  SubscriptionConsentType,
  type Prisma,
  type SubscriptionChargeStatus,
  type SubscriptionPeriodStatus,
  type SubscriptionStatus,
} from '@prisma/client';
import { renewalGraceEndsAt } from './billing-cycle';
import { AppError } from '@/common/errors/app-error';
import type { AppConfigService } from '@/config/app-config.service';
import type { PaymentGateway } from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  DEFAULT_CURRENCY,
  effectivePlanId,
  FREE_PLAN_ID,
  requirePlan,
  type Periodicity,
} from './plan-catalog';
import type {
  ConsentStateView,
  SubscriptionCheckoutView,
  SubscriptionView,
  SubscriptionViewStatus,
} from './subscriptions.types';

/**
 * Piezas compartidas por los servicios de suscripciones.
 *
 * No hay estado aquí: la suscripción, el cliente Prisma y la configuración
 * entran por parámetro, de modo que cada servicio cohesivo declare solo las
 * dependencias que usa. Las vistas y el acceso al gateway viven juntos para que
 * los cuatro flujos (ciclo de vida, cobros, confirmaciones y facturación diaria)
 * proyecten exactamente la misma forma.
 */

/** A quote is only valid for a short window: prices never live in the client. */
export const QUOTE_TTL_MS = 30 * 60 * 1000;

export const SUBSCRIPTION_INCLUDE = {
  coupons:{orderBy:{dueAt:'desc'},take:1,select:{planId:true,amountMinor:true,dueAt:true}},
  periods: { orderBy: { startsAt: 'desc' }, take: 6,
    include: { transferReports: { orderBy: { createdAt: 'desc' }, take: 1, select: { status: true } } } },
  charges: { orderBy: { createdAt: 'desc' }, take: 1 },
  consents: { where: { revokedAt: null } },
} satisfies Prisma.SubscriptionInclude;

export type SubscriptionRecord = Prisma.SubscriptionGetPayload<{
  include: typeof SUBSCRIPTION_INCLUDE;
}>;

/**
 * Write surface needed to keep `establishments.plan_id` aligned with the
 * subscription. Both `PrismaService` and the interactive transaction client
 * satisfy it.
 */
export interface PlanSyncClient {
  establishment: {
    update(args: {
      where: { id: string };
      data: { planId: string };
    }): Promise<unknown>;
  };
}

/** Row shape of the locked charge read in `handleConfirmation`. */
export interface WebhookRow {
  charge_id: string;
  subscription_id: string;
  period_id: string | null;
  quote_id: string | null;
  charge_status: SubscriptionChargeStatus;
  provider_transaction_id: string | null;
  /// `x_ref_payco` guardado en el cobro (null hasta la primera confirmación).
  charge_provider_ref: string | null;
  reference: string;
  amount_minor: bigint;
  currency: string;
  subscription_status: SubscriptionStatus;
  establishment_id: string;
  plan_id: string;
  periodicity: string;
  pending_plan_id: string | null;
  pending_plan_effective_at: Date | null;
  current_period_start: Date | null;
  current_period_end: Date | null;
  paused_at: Date | null;
  period_starts_at: Date | null;
  period_ends_at: Date | null;
  /// Plan con el que se cotizó el período (null en períodos antiguos).
  period_plan_id: string | null;
  /// Estado del período: un período `skipped` pertenece a un contrato superado.
  period_status: SubscriptionPeriodStatus | null;
  to_plan_id: string | null;
  /// Ciclo para el que se cotizó el ascenso.
  quote_period_start: Date | null;
  quote_period_end: Date | null;
}

/** Provider fields stamped on a charge once the gateway answers. */
export interface ChargeTouch {
  providerRef: string | null;
  providerTransactionId: string;
  providerStatus: string;
}

/** Subscription of the establishment or 404. */
export async function requireSubscription(
  prisma: PrismaService,
  establishmentId: string,
): Promise<SubscriptionRecord> {
  const subscription = await prisma.subscription.findUnique({
    where: { establishmentId },
    include: SUBSCRIPTION_INCLUDE,
  });

  if (!subscription) {
    throw new AppError(
      404,
      'SUBSCRIPTION_NOT_FOUND',
      'La sede no tiene una suscripción.',
    );
  }

  return subscription;
}

export async function logSubscriptionEvent(
  client: Pick<PrismaService, 'subscriptionEvent'>,
  subscriptionId: string,
  type: string,
  actorUserId: string | null,
  metadata?: Prisma.InputJsonValue,
): Promise<void> {
  await client.subscriptionEvent.create({
    data: { subscriptionId, type, actorUserId, ...(metadata ? { metadata } : {}) },
  });
}

/**
 * Escribe `establishments.plan_id` para que el plan contratado sea el que
 * resuelve `CapabilityResolver` y, por tanto, `eventos.gestionar`.
 *
 * Se llama solo desde estados confirmados (pago aprobado) o desde el paso a
 * Free (rechazo definitivo, fin de ciclo sin renovación). Un cobro `pending`
 * o `paid_unmatched` no la invoca: mientras no haya dinero confirmado la sede
 * conserva el plan que ya tenía.
 *
 * La escritura va en la misma transacción que el cambio de estado de la
 * suscripción. El trigger de `establishments.plan_id` sube la versión global
 * de autorización e invalida la caché de capacidades.
 */
export async function syncEstablishmentPlan(
  client: PlanSyncClient,
  establishmentId: string,
  planId: string,
): Promise<void> {
  await client.establishment.update({
    where: { id: establishmentId },
    data: { planId: requirePlan(planId).id },
  });
}

/** Gateway configuration or 503: sin configuración no se cobra. */
export function requireGateway(
  config: AppConfigService,
): NonNullable<AppConfigService['davipayConfig']> {
  const gatewayConfig = config.davipayConfig;
  if (!gatewayConfig) {
    throw new AppError(
      503,
      'SUBSCRIPTIONS_PAYMENTS_DISABLED',
      'El cobro de suscripciones no está habilitado.',
    );
  }
  return gatewayConfig;
}

export async function openCheckout(
  gateway: PaymentGateway,
  config: AppConfigService,
  reference: string,
  amountMinor: bigint,
  currency: string,
  description: string,
) {
  return gateway.createCheckoutSession({
    reference,
    amountMinor,
    currency,
    description,
    responseUrl: `${config.env.WEB_APP_URL}/suscripciones`,
    confirmationUrl: `${config.apiPublicUrl}/webhooks/davipay/subscriptions`,
  });
}

export function checkoutView(
  subscriptionId: string,
  charge: { id: string; reference: string },
  session: { sessionId: string; checkoutScriptUrl: string; testMode: boolean },
  amountMinor: bigint,
  currency: string,
): SubscriptionCheckoutView {
  return {
    subscriptionId,
    chargeId: charge.id,
    reference: charge.reference,
    amountMinor: amountMinor.toString(),
    currency,
    checkout: {
      sessionId: session.sessionId,
      checkoutScriptUrl: session.checkoutScriptUrl,
      testMode: session.testMode,
    },
  };
}

/** Plan vigente y ciclo del día: vista pública de la suscripción. */
export function subscriptionView(subscription: SubscriptionRecord): SubscriptionView {
  const status = subscription.status as SubscriptionViewStatus;
  const effectiveId = effectivePlanId(subscription.status, subscription.planId);
  const effective = requirePlan(effectiveId);
  const consents = consentView(subscription.consents);
  const latest = subscription.charges[0];

  return {
    establishmentId: subscription.establishmentId,
    status,
    planId: requirePlan(subscription.planId).id,
    planName: requirePlan(subscription.planId).name,
    effectivePlanId: effective.id,
    effectivePlanName: effective.name,
    effectiveLimits: effective.limits,
    periodicity: subscription.periodicity as Periodicity,
    priceMinor: subscription.priceMinor.toString(),
    currency: subscription.currency,
    currentPeriod:
      subscription.currentPeriodStart && subscription.currentPeriodEnd
        ? {
            startsAt: subscription.currentPeriodStart.toISOString(),
            endsAt: subscription.currentPeriodEnd.toISOString(),
          }
        : null,
    nextChargeAt: subscription.nextChargeAt?.toISOString() ?? null,
    graceEndsAt: status === 'active' && subscription.currentPeriodEnd && !subscription.cancelAtPeriodEnd &&
      subscription.periods.some((period) => period.startsAt.getTime() === subscription.currentPeriodEnd?.getTime()
        && (period.status === 'pending' || period.status === 'failed') && !period.paidAt)
      ? renewalGraceEndsAt(subscription.currentPeriodEnd).toISOString()
      : null,
    autoRenew: subscription.autoRenew,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    autoChargeConsent: {
      granted:
        subscription.autoChargeConsentAt !== null &&
        subscription.autoChargeRevokedAt === null,
      grantedAt: subscription.autoChargeConsentAt?.toISOString() ?? null,
      revokedAt: subscription.autoChargeRevokedAt?.toISOString() ?? null,
    },
    pendingChange: subscription.pendingPlanId
      ? {
          planId: subscription.pendingPlanId,
          effectiveAt:
            subscription.pendingPlanEffectiveAt?.toISOString() ??
            subscription.currentPeriodEnd?.toISOString() ??
            '',
        }
      : null,
    consents,
    ...(subscription.coupons?.[0] && subscription.coupons[0].dueAt.getTime()===subscription.currentPeriodEnd?.getTime() &&
      subscription.coupons[0].planId===(subscription.pendingPlanId??subscription.planId) ?
      {couponAmountMinor:subscription.coupons[0].amountMinor.toString()}:{}),
    periods: subscription.periods.map((period) => ({
      transferStatus: period.transferReports?.[0]?.status ?? null,
      id: period.id,
      startsAt: period.startsAt.toISOString(),
      endsAt: period.endsAt.toISOString(),
      dueAt: period.dueAt.toISOString(),
      amountMinor: period.amountMinor.toString(),
      currency: period.currency,
      status: period.status,
      paidAt: period.paidAt?.toISOString() ?? null,
    })),
    latestCharge: latest
      ? {
          id: latest.id,
          reference: latest.reference,
          status: latest.status,
          awaitingVerification: latest.status === 'paid_unmatched' ||
            (latest.status === 'pending' && !!latest.providerTransactionId),
          amountMinor: latest.amountMinor.toString(),
          currency: latest.currency,
          providerStatus: latest.providerStatus,
          createdAt: latest.createdAt.toISOString(),
          confirmedAt: latest.confirmedAt?.toISOString() ?? null,
        }
      : null,
  };
}

export function emptySubscriptionView(establishmentId: string): SubscriptionView {
  const free = requirePlan(FREE_PLAN_ID);

  return {
    establishmentId,
    status: 'none',
    planId: free.id,
    planName: free.name,
    effectivePlanId: free.id,
    effectivePlanName: free.name,
    effectiveLimits: free.limits,
    periodicity: null,
    priceMinor: null,
    currency: DEFAULT_CURRENCY,
    currentPeriod: null,
    nextChargeAt: null,
    graceEndsAt: null,
    autoRenew: false,
    cancelAtPeriodEnd: false,
    autoChargeConsent: { granted: false, grantedAt: null, revokedAt: null },
    pendingChange: null,
    consents: {
      storedReference: { granted: false, grantedAt: null, revokedAt: null },
      maskedCardData: { granted: false, grantedAt: null, revokedAt: null },
    },
    periods: [],
    latestCharge: null,
  };
}

export function consentView(
  consents: { type: SubscriptionConsentType; grantedAt: Date; revokedAt: Date | null }[],
): {
  storedReference: ConsentStateView;
  maskedCardData: ConsentStateView;
} {
  const state = (type: SubscriptionConsentType): ConsentStateView => {
    const active = consents.find(
      (consent) => consent.type === type && consent.revokedAt === null,
    );
    return {
      granted: active !== undefined,
      grantedAt: active?.grantedAt.toISOString() ?? null,
      revokedAt: null,
    };
  };

  return {
    storedReference: state(SubscriptionConsentType.stored_reference),
    maskedCardData: state(SubscriptionConsentType.masked_card_data),
  };
}

/**
 * Prisma raises P2002 on a unique violation. Checked structurally so tests can
 * throw a plain object and the flow stays the same.
 */
export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/** The consent must be granted and not revoked afterwards. */
export function hasAutoChargeConsent(subscription: {
  autoChargeConsentAt: Date | null;
  autoChargeRevokedAt: Date | null;
}): boolean {
  return (
    subscription.autoChargeConsentAt !== null &&
    (subscription.autoChargeRevokedAt === null ||
      subscription.autoChargeRevokedAt < subscription.autoChargeConsentAt)
  );
}
