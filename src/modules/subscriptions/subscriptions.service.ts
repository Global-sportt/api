import { Injectable } from '@nestjs/common';
import {
  SubscriptionConsentType,
  SubscriptionStatus,
  type Prisma,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import { AppConfigService } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';
import { quoteRemainingCycle } from './billing-cycle';
import {
  DEFAULT_CURRENCY,
  effectivePlanId,
  FREE_PLAN_ID,
  isUpgrade,
  PERIODICITIES,
  PLAN_CATALOG,
  requirePaidPlan,
  requirePlan,
  type Periodicity,
} from './plan-catalog';
import type {
  ConsentStateView,
  PlanCatalogView,
  PlanView,
  SubscriptionView,
  SubscriptionViewStatus,
  UpgradeQuoteView,
} from './subscriptions.types';

/** A quote is only valid for a short window: prices never live in the client. */
const QUOTE_TTL_MS = 30 * 60 * 1000;

/**
 * Whether the current provider issues tokenized references we can store. The
 * verified DaviPay contract (checkout session + confirmation webhook) does not,
 * so the payment-method endpoint answers 501 instead of inventing a call.
 */
const PROVIDER_TOKENIZATION_SUPPORTED = false;

const SUBSCRIPTION_INCLUDE = {
  periods: { orderBy: { startsAt: 'desc' }, take: 6 },
  charges: { orderBy: { createdAt: 'desc' }, take: 1 },
  consents: { where: { revokedAt: null } },
} satisfies Prisma.SubscriptionInclude;

type SubscriptionRecord = Prisma.SubscriptionGetPayload<{
  include: typeof SUBSCRIPTION_INCLUDE;
}>;

/**
 * Subscription lifecycle of an establishment.
 *
 * The venue keeps one subscription (`establishment_id` is unique) and every
 * cycle is a `SubscriptionPeriod`; charges are attempts against a period or an
 * upgrade quote. Only a verified gateway confirmation moves money or the plan:
 * `pending` never pauses, a definitive rejection pauses and applies the Free
 * limits, and a confirmed payment restores the contracted plan.
 *
 * The plan *identity* belongs to the plans CU; this service only stores the
 * contracted `planId` and never rewrites `establishments.plan_id`.
 */
@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly logger: AppLogger,
  ) {}

  /** `GET /subscriptions/plans`: commercial catalogue with prices and limits. */
  listPlans(): PlanCatalogView {
    return {
      currency: DEFAULT_CURRENCY,
      periodicities: PERIODICITIES,
      plans: PLAN_CATALOG.map(toPlanView),
    };
  }

  /** `GET /establishments/:id/subscription`: current plan and short history. */
  async getCurrent(establishmentId: string): Promise<SubscriptionView> {
    const subscription = await this.prisma.subscription.findUnique({
      where: { establishmentId },
      include: SUBSCRIPTION_INCLUDE,
    });

    if (!subscription) {
      return emptySubscriptionView(establishmentId);
    }

    return this.toView(subscription);
  }

  /**
   * `POST .../upgrade-quote`: quotes the pro-rated difference for the rest of
   * the cycle. It never charges: the client must confirm the quote explicitly.
   */
  async quoteUpgrade(
    establishmentId: string,
    actorId: string,
    planId: string,
    now: Date = new Date(),
  ): Promise<UpgradeQuoteView> {
    const subscription = await this.requireSubscription(establishmentId);

    if (subscription.status !== SubscriptionStatus.active) {
      throw new AppError(
        409,
        'SUBSCRIPTION_NOT_ACTIVE',
        'Solo una suscripción activa puede promover de plan.',
      );
    }

    const target = requirePaidPlan(planId);
    if (!isUpgrade(subscription.planId, target.id)) {
      throw new AppError(
        409,
        'NOT_AN_UPGRADE',
        'El plan objetivo no es superior al contratado. Usa el descenso.',
      );
    }

    if (
      subscription.currentPeriodStart === null ||
      subscription.currentPeriodEnd === null
    ) {
      throw new AppError(
        409,
        'SUBSCRIPTION_WITHOUT_PERIOD',
        'La suscripción no tiene un período vigente.',
      );
    }

    const quote = quoteRemainingCycle({
      currentPriceMinor: subscription.priceMinor,
      targetPriceMinor: target.prices[subscription.periodicity as Periodicity],
      periodStart: subscription.currentPeriodStart,
      periodEnd: subscription.currentPeriodEnd,
      now,
    });

    if (quote.remainingDays <= 0) {
      throw new AppError(
        409,
        'CYCLE_ALREADY_ENDED',
        'El ciclo ya terminó: el plan nuevo se contrata al renovar.',
      );
    }

    const created = await this.prisma.subscriptionQuote.create({
      data: {
        subscriptionId: subscription.id,
        fromPlanId: subscription.planId,
        toPlanId: target.id,
        amountMinor: quote.amountMinor,
        currency: subscription.currency,
        periodStart: subscription.currentPeriodStart,
        periodEnd: subscription.currentPeriodEnd,
        remainingDays: quote.remainingDays,
        expiresAt: new Date(now.getTime() + QUOTE_TTL_MS),
      },
    });

    await this.logEvent(subscription.id, 'upgrade_quoted', actorId, {
      quoteId: created.id,
      toPlanId: target.id,
      amountMinor: quote.amountMinor.toString(),
      remainingDays: quote.remainingDays,
    });

    return {
      id: created.id,
      fromPlanId: created.fromPlanId,
      toPlanId: created.toPlanId,
      amountMinor: created.amountMinor.toString(),
      currency: created.currency,
      remainingDays: created.remainingDays,
      periodStart: created.periodStart.toISOString(),
      periodEnd: created.periodEnd.toISOString(),
      expiresAt: created.expiresAt.toISOString(),
    };
  }

  /**
   * `POST .../downgrade`: schedules the change for the next cycle. Downgrading
   * to `free` also cancels the renewal; the current cycle keeps its plan.
   */
  async scheduleDowngrade(
    establishmentId: string,
    actorId: string,
    planId: string,
    now: Date = new Date(),
  ): Promise<SubscriptionView> {
    const subscription = await this.requireSubscription(establishmentId);

    if (subscription.status !== SubscriptionStatus.active) {
      throw new AppError(
        409,
        'SUBSCRIPTION_NOT_ACTIVE',
        'Solo una suscripción activa puede programar un descenso.',
      );
    }

    const target = requirePlan(planId);
    if (target.id === subscription.planId) {
      throw new AppError(
        409,
        'SAME_PLAN',
        'La suscripción ya está en ese plan.',
      );
    }
    if (!isUpgrade(target.id, subscription.planId)) {
      throw new AppError(
        409,
        'NOT_A_DOWNGRADE',
        'El plan objetivo es superior: usa la cotización de ascenso.',
      );
    }
    if (subscription.currentPeriodEnd === null) {
      throw new AppError(
        409,
        'SUBSCRIPTION_WITHOUT_PERIOD',
        'La suscripción no tiene un período vigente.',
      );
    }

    const updated = await this.prisma.subscription.update({
      where: { id: subscription.id },
      data: {
        pendingPlanId: target.id,
        pendingPlanEffectiveAt: subscription.currentPeriodEnd,
        cancelAtPeriodEnd: target.id === FREE_PLAN_ID,
      },
      include: SUBSCRIPTION_INCLUDE,
    });

    await this.logEvent(subscription.id, 'downgrade_scheduled', actorId, {
      planId: target.id,
      effectiveAt: subscription.currentPeriodEnd.toISOString(),
    });

    return this.toView(updated);
  }

  /** `GET .../consents`: which data consents are currently granted. */
  async listConsents(
    establishmentId: string,
  ): Promise<Record<'storedReference' | 'maskedCardData', ConsentStateView>> {
    const subscription = await this.requireSubscription(establishmentId);
    return consentView(subscription.consents);
  }

  /** Grants one data consent. Repeating it returns the current state. */
  async grantConsent(
    establishmentId: string,
    actorId: string,
    type: SubscriptionConsentType,
    now: Date = new Date(),
  ): Promise<ConsentStateView> {
    const subscription = await this.requireSubscription(establishmentId);
    const active = subscription.consents.find(
      (consent) => consent.type === type && consent.revokedAt === null,
    );

    if (active) {
      return {
        granted: true,
        grantedAt: active.grantedAt.toISOString(),
        revokedAt: null,
      };
    }

    const created = await this.prisma.subscriptionConsent.create({
      data: {
        subscriptionId: subscription.id,
        type,
        grantedByUserId: actorId,
        grantedAt: now,
      },
    });

    await this.logEvent(subscription.id, 'consent_granted', actorId, { type });

    return {
      granted: true,
      grantedAt: created.grantedAt.toISOString(),
      revokedAt: null,
    };
  }

  /**
   * Revokes a data consent and erases whatever it was protecting: a revoked
   * consent must not leave a stored token or masked digits behind.
   */
  async revokeConsent(
    establishmentId: string,
    actorId: string,
    type: SubscriptionConsentType,
    now: Date = new Date(),
  ): Promise<ConsentStateView> {
    const subscription = await this.requireSubscription(establishmentId);
    const active = subscription.consents.find(
      (consent) => consent.type === type && consent.revokedAt === null,
    );

    if (!active) {
      throw new AppError(
        404,
        'CONSENT_NOT_GRANTED',
        'Ese consentimiento no está vigente.',
      );
    }

    const revoked = await this.prisma.$transaction(async (tx) => {
      const row = await tx.subscriptionConsent.update({
        where: { id: active.id },
        data: { revokedAt: now, revokedByUserId: actorId },
      });

      await tx.subscription.update({
        where: { id: subscription.id },
        data:
          type === SubscriptionConsentType.stored_reference
            ? { providerTokenRef: null }
            : { maskedCard: null },
      });

      return row;
    });

    await this.logEvent(subscription.id, 'consent_revoked', actorId, { type });

    return {
      granted: false,
      grantedAt: revoked.grantedAt.toISOString(),
      revokedAt: revoked.revokedAt?.toISOString() ?? now.toISOString(),
    };
  }

  /** Grants the revocable automatic-charge consent (independent of data). */
  async grantAutoChargeConsent(
    establishmentId: string,
    actorId: string,
    now: Date = new Date(),
  ): Promise<SubscriptionView> {
    const subscription = await this.requireSubscription(establishmentId);

    const updated = await this.prisma.subscription.update({
      where: { id: subscription.id },
      data: { autoChargeConsentAt: now, autoChargeRevokedAt: null },
      include: SUBSCRIPTION_INCLUDE,
    });

    await this.logEvent(subscription.id, 'auto_charge_consent_granted', actorId);

    return this.toView(updated);
  }

  /** Revokes automatic charging without touching the subscription itself. */
  async revokeAutoChargeConsent(
    establishmentId: string,
    actorId: string,
    now: Date = new Date(),
  ): Promise<SubscriptionView> {
    const subscription = await this.requireSubscription(establishmentId);

    const updated = await this.prisma.subscription.update({
      where: { id: subscription.id },
      data: { autoChargeRevokedAt: now },
      include: SUBSCRIPTION_INCLUDE,
    });

    await this.logEvent(subscription.id, 'auto_charge_consent_revoked', actorId);

    return this.toView(updated);
  }

  /**
   * Stores a tokenized reference and/or masked digits. It requires the matching
   * consent first and a provider that actually issues tokenized references;
   * DaviPay does not, so this returns 501 instead of calling an invented API.
   */
  async attachPaymentMethod(
    establishmentId: string,
    actorId: string,
    input: { tokenReference?: string; maskedCard?: string },
    now: Date = new Date(),
  ): Promise<never> {
    const subscription = await this.requireSubscription(establishmentId);
    const consents = consentView(subscription.consents);

    if (input.tokenReference && !consents.storedReference.granted) {
      throw new AppError(
        403,
        'CONSENT_REQUIRED',
        'Falta el consentimiento para almacenar la referencia tokenizada.',
      );
    }
    if (input.maskedCard && !consents.maskedCardData.granted) {
      throw new AppError(
        403,
        'CONSENT_REQUIRED',
        'Falta el consentimiento para almacenar datos enmascarados.',
      );
    }
    if (!input.tokenReference && !input.maskedCard) {
      throw new AppError(
        400,
        'PAYMENT_METHOD_EMPTY',
        'Envía una referencia tokenizada o los dígitos enmascarados.',
      );
    }

    if (!PROVIDER_TOKENIZATION_SUPPORTED) {
      this.logger.raw.info(
        {
          event: 'subscription_tokenization_unsupported',
          establishmentId,
          actorId,
          consentIds: subscription.consents.map((consent) => consent.id),
          now: now.toISOString(),
        },
        'subscription_tokenization_unsupported',
      );
      throw new AppError(
        501,
        'PROVIDER_TOKENIZATION_UNSUPPORTED',
        'DaviPay no emite todavía referencias tokenizadas: no hay contrato para guardar el método.',
      );
    }

    throw new AppError(501, 'NOT_IMPLEMENTED', 'No implementado.');
  }

  /** Subscription of the establishment or 404. */
  protected async requireSubscription(
    establishmentId: string,
  ): Promise<SubscriptionRecord> {
    const subscription = await this.prisma.subscription.findUnique({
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

  protected async logEvent(
    subscriptionId: string,
    type: string,
    actorUserId: string | null,
    metadata?: Prisma.InputJsonValue,
  ): Promise<void> {
    await this.prisma.subscriptionEvent.create({
      data: { subscriptionId, type, actorUserId, ...(metadata ? { metadata } : {}) },
    });
  }

  protected toView(subscription: SubscriptionRecord): SubscriptionView {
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
      periods: subscription.periods.map((period) => ({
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
            amountMinor: latest.amountMinor.toString(),
            currency: latest.currency,
            providerStatus: latest.providerStatus,
            createdAt: latest.createdAt.toISOString(),
            confirmedAt: latest.confirmedAt?.toISOString() ?? null,
          }
        : null,
    };
  }
}

function toPlanView(plan: (typeof PLAN_CATALOG)[number]): PlanView {
  return {
    id: plan.id,
    name: plan.name,
    tier: plan.tier,
    prices: plan.prices
      ? {
          monthly: plan.prices.monthly.toString(),
          quarterly: plan.prices.quarterly.toString(),
          yearly: plan.prices.yearly.toString(),
        }
      : null,
    limits: plan.limits,
  };
}

function consentView(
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

function emptySubscriptionView(establishmentId: string): SubscriptionView {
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
