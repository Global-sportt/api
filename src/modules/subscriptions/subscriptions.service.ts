import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  SubscriptionChargeStatus,
  SubscriptionConsentType,
  SubscriptionPeriodStatus,
  SubscriptionQuoteStatus,
  SubscriptionStatus,
  type Prisma,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import { AppConfigService } from '@/config/app-config.service';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import { PrismaService } from '@/prisma/prisma.service';
import { addPeriod, quoteRemainingCycle } from './billing-cycle';
import {
  DEFAULT_CURRENCY,
  effectivePlanId,
  findPlan,
  FREE_PLAN_ID,
  isUpgrade,
  PERIODICITIES,
  PLAN_CATALOG,
  PLAN_IDS,
  priceFor,
  requirePaidPlan,
  requirePlan,
  type Periodicity,
} from './plan-catalog';
import type {
  ConsentStateView,
  DailyBillingSummary,
  PlanCatalogView,
  PlanView,
  PublicPlanCatalogView,
  SubscriptionCheckoutView,
  SubscriptionConfirmationResult,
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
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
  ) {}

  /** `GET /subscriptions/plans`: commercial catalogue with prices and limits. */
  listPlans(): PlanCatalogView {
    return {
      currency: DEFAULT_CURRENCY,
      periodicities: PERIODICITIES,
      plans: PLAN_CATALOG.map(toPlanView),
    };
  }

  /**
   * `GET /public/plans`: catálogo comercial sin sesión para el sitio.
   *
   * Mismo sobre que `listPlans` (`currency`, `periodicities`, `plans`) y, por
   * plan, identificador, nombre visible y `prices`. Se omiten los datos
   * internos (`tier`, `limits`) y no se expone nada de la sede: ni
   * `establishments.plan_id`, ni suscripciones, ni cobros.
   *
   * Solo publica la oferta activa: los planes del catálogo comercial que este
   * CU sabe vender y que además existen en la base. Un plan creado a mano sin
   * precio no se publica en vez de inventarle uno.
   */
  async publicCatalog(): Promise<PublicPlanCatalogView> {
    const rows = await this.prisma.plan.findMany({
      select: {
        id: true,
        name: true,
        benefits: {
          select: { capabilityCode: true, label: true },
          orderBy: { capabilityCode: 'asc' },
        },
      },
    });

    const byId = new Map(rows.map((plan) => [plan.id, plan]));

    return {
      currency: DEFAULT_CURRENCY,
      periodicities: PERIODICITIES,
      plans: PLAN_IDS.flatMap((planId) => {
        const plan = byId.get(planId);
        const definition = findPlan(planId);
        if (!plan || !definition) return [];
        return [
          {
            id: plan.id,
            name: plan.name,
            prices: toPlanPrices(definition.prices),
            benefits: plan.benefits.map((benefit) => ({
              capability: benefit.capabilityCode,
              label: benefit.label,
            })),
          },
        ];
      }),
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
      scheduledAt: now.toISOString(),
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

  /**
   * `POST .../subscription`: first contract. Opens a checkout session for the
   * first period; the plan stays Free until the gateway confirms the payment.
   */
  async start(
    establishmentId: string,
    actorId: string,
    input: { planId: string; periodicity: Periodicity },
    now: Date = new Date(),
  ): Promise<SubscriptionCheckoutView> {
    const plan = requirePaidPlan(input.planId);
    const priceMinor = plan.prices[input.periodicity];
    this.requireGateway();

    const existing = await this.prisma.subscription.findUnique({
      where: { establishmentId },
      select: { id: true },
    });
    if (existing) {
      throw new AppError(
        409,
        'SUBSCRIPTION_ALREADY_EXISTS',
        'La sede ya tiene una suscripción. Usa la sesión de pago o el cambio de plan.',
      );
    }

    const periodEnd = addPeriod(now, input.periodicity);
    const reference = `sub_${randomUUID()}`;
    const session = await this.openCheckout(
      reference,
      priceMinor,
      DEFAULT_CURRENCY,
      `Plan ${plan.name} · ${input.periodicity}`,
    );

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const subscription = await tx.subscription.create({
          data: {
            establishmentId,
            planId: plan.id,
            status: SubscriptionStatus.pending_payment,
            periodicity: input.periodicity,
            priceMinor,
            currency: DEFAULT_CURRENCY,
            nextChargeAt: periodEnd,
          },
          select: { id: true },
        });

        const period = await tx.subscriptionPeriod.create({
          data: {
            subscriptionId: subscription.id,
            startsAt: now,
            endsAt: periodEnd,
            dueAt: now,
            amountMinor: priceMinor,
            currency: DEFAULT_CURRENCY,
            status: SubscriptionPeriodStatus.pending,
          },
          select: { id: true },
        });

        const charge = await tx.subscriptionCharge.create({
          data: {
            subscriptionId: subscription.id,
            periodId: period.id,
            attempt: 1,
            reference,
            amountMinor: priceMinor,
            currency: DEFAULT_CURRENCY,
            checkoutSessionId: session.sessionId,
          },
          select: { id: true, reference: true },
        });

        return { subscription, charge };
      });

      await this.logEvent(created.subscription.id, 'subscription_started', actorId, {
        planId: plan.id,
        periodicity: input.periodicity,
        reference: created.charge.reference,
      });

      return this.checkoutView(created.subscription.id, created.charge, session, priceMinor);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError(
          409,
          'SUBSCRIPTION_ALREADY_EXISTS',
          'La sede ya tiene una suscripción.',
        );
      }
      throw error;
    }
  }

  /**
   * `POST .../payment-session`: checkout for the outstanding period. It reuses
   * a live session; after a definitive rejection it opens the next attempt on
   * the same period (the daily job never does this).
   */
  async createPaymentSession(
    establishmentId: string,
    actorId: string,
    now: Date = new Date(),
  ): Promise<SubscriptionCheckoutView> {
    const subscription = await this.requireSubscription(establishmentId);
    const gatewayConfig = this.requireGateway();

    if (subscription.status === SubscriptionStatus.expired) {
      throw new AppError(
        409,
        'SUBSCRIPTION_EXPIRED',
        'La suscripción terminó. Contrata un plan de nuevo.',
      );
    }

    const period = await this.prisma.subscriptionPeriod.findFirst({
      where: {
        subscriptionId: subscription.id,
        status: {
          in: [SubscriptionPeriodStatus.pending, SubscriptionPeriodStatus.failed],
        },
      },
      orderBy: { startsAt: 'asc' },
      select: {
        id: true,
        amountMinor: true,
        currency: true,
        startsAt: true,
      },
    });

    if (!period) {
      throw new AppError(
        409,
        'NOTHING_TO_PAY',
        'No hay un período pendiente de pago.',
      );
    }

    const latest = await this.prisma.subscriptionCharge.findFirst({
      where: { periodId: period.id },
      orderBy: { attempt: 'desc' },
      select: {
        id: true,
        reference: true,
        status: true,
        attempt: true,
        checkoutSessionId: true,
      },
    });

    if (latest?.status === SubscriptionChargeStatus.paid) {
      throw new AppError(
        409,
        'PERIOD_ALREADY_PAID',
        'El período ya está pagado.',
      );
    }

    if (
      latest?.status === SubscriptionChargeStatus.pending &&
      latest.checkoutSessionId
    ) {
      return this.checkoutView(
        subscription.id,
        { id: latest.id, reference: latest.reference },
        {
          sessionId: latest.checkoutSessionId,
          checkoutScriptUrl: gatewayConfig.checkoutScriptUrl,
          testMode: gatewayConfig.testMode,
        },
        period.amountMinor,
      );
    }

    const attempt = (latest?.attempt ?? 0) + 1;
    const reference = `sub_${randomUUID()}`;
    const session = await this.openCheckout(
      reference,
      period.amountMinor,
      period.currency,
      `Período ${period.startsAt.toISOString().slice(0, 10)}`,
    );

    try {
      const charge = await this.prisma.subscriptionCharge.create({
        data: {
          subscriptionId: subscription.id,
          periodId: period.id,
          attempt,
          reference,
          amountMinor: period.amountMinor,
          currency: period.currency,
          checkoutSessionId: session.sessionId,
        },
        select: { id: true, reference: true },
      });

      await this.logEvent(subscription.id, 'payment_session_created', actorId, {
        periodId: period.id,
        attempt,
        reference,
        now: now.toISOString(),
      });

      return this.checkoutView(
        subscription.id,
        charge,
        session,
        period.amountMinor,
      );
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;

      const raced = await this.prisma.subscriptionCharge.findFirst({
        where: { periodId: period.id, attempt },
        select: { id: true, reference: true, checkoutSessionId: true },
      });
      if (raced?.checkoutSessionId) {
        return this.checkoutView(
          subscription.id,
          raced,
          {
            sessionId: raced.checkoutSessionId,
            checkoutScriptUrl: gatewayConfig.checkoutScriptUrl,
            testMode: gatewayConfig.testMode,
          },
          period.amountMinor,
        );
      }
      throw error;
    }
  }

  /**
   * `POST .../upgrade`: turns a quote into a charge. It requires the explicit
   * `confirmed: true` and never applies the plan here: the webhook does that
   * once the provider confirms the money.
   */
  async confirmUpgrade(
    establishmentId: string,
    actorId: string,
    quoteId: string,
    confirmed: boolean,
    now: Date = new Date(),
  ): Promise<SubscriptionCheckoutView> {
    if (confirmed !== true) {
      throw new AppError(
        409,
        'UPGRADE_NOT_CONFIRMED',
        'Debes confirmar la cotización para activarla.',
      );
    }

    const subscription = await this.requireSubscription(establishmentId);
    const gatewayConfig = this.requireGateway();

    const quote = await this.prisma.subscriptionQuote.findFirst({
      where: { id: quoteId, subscriptionId: subscription.id },
    });
    if (!quote) {
      throw new AppError(404, 'QUOTE_NOT_FOUND', 'La cotización no existe.');
    }

    if (quote.status === SubscriptionQuoteStatus.confirmed) {
      const charge = await this.prisma.subscriptionCharge.findUnique({
        where: { quoteId: quote.id },
        select: { id: true, reference: true, checkoutSessionId: true },
      });
      if (charge?.checkoutSessionId) {
        return this.checkoutView(
          subscription.id,
          charge,
          {
            sessionId: charge.checkoutSessionId,
            checkoutScriptUrl: gatewayConfig.checkoutScriptUrl,
            testMode: gatewayConfig.testMode,
          },
          quote.amountMinor,
        );
      }
      throw new AppError(
        409,
        'QUOTE_ALREADY_CONFIRMED',
        'La cotización ya fue confirmada.',
      );
    }

    if (
      quote.status !== SubscriptionQuoteStatus.pending ||
      quote.expiresAt.getTime() <= now.getTime()
    ) {
      await this.prisma.subscriptionQuote.update({
        where: { id: quote.id },
        data: { status: SubscriptionQuoteStatus.expired },
      });
      throw new AppError(
        409,
        'QUOTE_EXPIRED',
        'La cotización caducó. Vuelve a cotizar el ascenso.',
      );
    }

    if (subscription.status !== SubscriptionStatus.active) {
      throw new AppError(
        409,
        'SUBSCRIPTION_NOT_ACTIVE',
        'Solo una suscripción activa puede promover de plan.',
      );
    }

    const target = requirePaidPlan(quote.toPlanId);
    const expected = quoteRemainingCycle({
      currentPriceMinor: subscription.priceMinor,
      targetPriceMinor: target.prices[subscription.periodicity as Periodicity],
      periodStart: quote.periodStart,
      periodEnd: quote.periodEnd,
      now,
    });
    if (expected.amountMinor !== quote.amountMinor) {
      throw new AppError(
        409,
        'QUOTE_OUTDATED',
        'La cotización ya no coincide con el ciclo. Vuelve a cotizar.',
      );
    }

    const reference = `sub_${randomUUID()}`;
    const session = await this.openCheckout(
      reference,
      quote.amountMinor,
      quote.currency,
      `Ascenso a ${target.name}`,
    );

    try {
      const charge = await this.prisma.$transaction(async (tx) => {
        const created = await tx.subscriptionCharge.create({
          data: {
            subscriptionId: subscription.id,
            quoteId: quote.id,
            attempt: 1,
            reference,
            amountMinor: quote.amountMinor,
            currency: quote.currency,
            checkoutSessionId: session.sessionId,
          },
          select: { id: true, reference: true },
        });

        await tx.subscriptionQuote.update({
          where: { id: quote.id },
          data: {
            status: SubscriptionQuoteStatus.confirmed,
            confirmedAt: now,
          },
        });

        await tx.subscription.update({
          where: { id: subscription.id },
          data: {
            pendingPlanId: quote.toPlanId,
            pendingPlanEffectiveAt: now,
            cancelAtPeriodEnd: false,
          },
        });

        return created;
      });

      await this.logEvent(subscription.id, 'upgrade_confirmed', actorId, {
        quoteId: quote.id,
        toPlanId: quote.toPlanId,
        amountMinor: quote.amountMinor.toString(),
        reference,
      });

      return this.checkoutView(
        subscription.id,
        charge,
        session,
        quote.amountMinor,
      );
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      throw new AppError(
        409,
        'QUOTE_ALREADY_CONFIRMED',
        'La cotización ya fue confirmada.',
      );
    }
  }

  /**
   * Gateway confirmation. The signature is verified by the gateway adapter
   * before this method; the charge row is locked inside the transaction so a
   * retried webhook is acknowledged instead of applied twice.
   */
  async handleConfirmation(
    payload: Record<string, unknown>,
    now: Date = new Date(),
  ): Promise<SubscriptionConfirmationResult> {
    this.requireGateway();
    const confirmation = this.gateway.parseConfirmation(payload);

    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<WebhookRow[]>`
        SELECT
          c.id AS charge_id,
          c.subscription_id,
          c.period_id,
          c.quote_id,
          c.status AS charge_status,
          c.provider_transaction_id,
          c.reference,
          c.amount_minor,
          c.currency,
          s.status AS subscription_status,
          s.establishment_id,
          s.plan_id,
          s.periodicity,
          s.pending_plan_id,
          s.pending_plan_effective_at,
          s.current_period_end,
          s.paused_at,
          p.starts_at AS period_starts_at,
          p.ends_at AS period_ends_at,
          q.to_plan_id
        FROM "subscription_charges" c
        JOIN "subscriptions" s ON s.id = c.subscription_id
        LEFT JOIN "subscription_periods" p ON p.id = c.period_id
        LEFT JOIN "subscription_quotes" q ON q.id = c.quote_id
        WHERE c.reference = ${confirmation.reference}
        FOR UPDATE OF c
      `;

      const charge = rows[0];
      if (!charge) {
        throw new AppError(
          404,
          'SUBSCRIPTION_CHARGE_NOT_FOUND',
          'La referencia no corresponde a un cobro de suscripción.',
        );
      }

      if (charge.provider_transaction_id !== null) {
        if (
          charge.provider_transaction_id === confirmation.providerTransactionId
        ) {
          return {
            reference: confirmation.reference,
            chargeStatus: charge.charge_status,
            subscriptionStatus: charge.subscription_status,
            appliedPlanId: effectivePlanId(
              charge.subscription_status,
              charge.plan_id,
            ),
            alreadyProcessed: true,
          };
        }
        throw new AppError(
          409,
          'SUBSCRIPTION_REFERENCE_REUSED',
          'La referencia ya fue confirmada por otra transacción.',
        );
      }

      const amountMatches =
        confirmation.amountMinor === null ||
        (confirmation.amountMinor === charge.amount_minor &&
          (confirmation.currency === null ||
            confirmation.currency === charge.currency));

      const touchCharge = {
        providerRef: confirmation.providerRef,
        providerTransactionId: confirmation.providerTransactionId,
        providerStatus: confirmation.rawStatus,
      };

      if (confirmation.status === 'approved') {
        if (!amountMatches) {
          await tx.subscriptionCharge.update({
            where: { id: charge.charge_id },
            data: {
              ...touchCharge,
              status: SubscriptionChargeStatus.paid_unmatched,
              confirmedAt: now,
            },
          });
          this.logger.raw.warn(
            {
              event: 'subscription_amount_mismatch',
              reference: confirmation.reference,
              expectedMinor: charge.amount_minor.toString(),
              receivedMinor: confirmation.amountMinor?.toString() ?? null,
            },
            'subscription_amount_mismatch',
          );
          return {
            reference: confirmation.reference,
            chargeStatus: SubscriptionChargeStatus.paid_unmatched,
            subscriptionStatus: charge.subscription_status,
            appliedPlanId: effectivePlanId(
              charge.subscription_status,
              charge.plan_id,
            ),
            alreadyProcessed: false,
          };
        }

        if (charge.period_id && charge.period_starts_at && charge.period_ends_at) {
          await this.applyPaidPeriod(tx, charge, now, touchCharge);
          return this.confirmedResult(confirmation.reference, charge.plan_id);
        }

        if (charge.quote_id && charge.to_plan_id) {
          await this.applyPaidQuote(tx, charge, now, touchCharge);
          return this.confirmedResult(confirmation.reference, charge.to_plan_id);
        }

        throw new AppError(
          409,
          'SUBSCRIPTION_CHARGE_UNLINKED',
          'El cobro no está ligado a un período ni a una cotización.',
        );
      }

      if (confirmation.status === 'pending') {
        await tx.subscriptionCharge.update({
          where: { id: charge.charge_id },
          data: { ...touchCharge, status: SubscriptionChargeStatus.pending },
        });
        await tx.subscriptionEvent.create({
          data: {
            subscriptionId: charge.subscription_id,
            type: 'payment_pending',
            actorUserId: null,
            metadata: { reference: confirmation.reference },
          },
        });
        return {
          reference: confirmation.reference,
          chargeStatus: SubscriptionChargeStatus.pending,
          subscriptionStatus: charge.subscription_status,
          appliedPlanId: effectivePlanId(
            charge.subscription_status,
            charge.plan_id,
          ),
          alreadyProcessed: false,
        };
      }

      // Declined or failed: definitive. Pause and fall back to Free limits.
      const rejected =
        confirmation.status === 'declined'
          ? SubscriptionChargeStatus.declined
          : SubscriptionChargeStatus.failed;

      await tx.subscriptionCharge.update({
        where: { id: charge.charge_id },
        data: { ...touchCharge, status: rejected },
      });
      if (charge.period_id) {
        await tx.subscriptionPeriod.update({
          where: { id: charge.period_id },
          data: { status: SubscriptionPeriodStatus.failed },
        });
      }

      const pausedStatus =
        charge.subscription_status === SubscriptionStatus.expired
          ? SubscriptionStatus.expired
          : SubscriptionStatus.paused;

      if (pausedStatus === SubscriptionStatus.paused) {
        await tx.subscription.update({
          where: { id: charge.subscription_id },
          data: {
            status: SubscriptionStatus.paused,
            pausedAt: charge.paused_at ?? now,
            lastFailureAt: now,
          },
        });
        await tx.subscriptionEvent.create({
          data: {
            subscriptionId: charge.subscription_id,
            type: 'subscription_paused',
            actorUserId: null,
            metadata: {
              reference: confirmation.reference,
              providerStatus: confirmation.rawStatus,
            },
          },
        });
      }

      // Un rechazo definitivo pausa la suscripción y deja la sede en Free: el
      // plan efectivo no puede seguir siendo el de pago sin un cobro confirmado.
      await this.syncEstablishmentPlan(
        tx,
        charge.establishment_id,
        FREE_PLAN_ID,
      );

      return {
        reference: confirmation.reference,
        chargeStatus: rejected,
        subscriptionStatus: pausedStatus,
        appliedPlanId: FREE_PLAN_ID,
        alreadyProcessed: false,
      };
    });
  }

  /**
   * Daily billing. One automatic charge per period, ever: the period row is
   * unique per start date and the charge is unique per `(period, attempt=1)`.
   * Without the revocable automatic-charge consent it opens no session; the
   * venue can still pay from the portal.
   */
  async runDailyBilling(now: Date = new Date()): Promise<DailyBillingSummary> {
    const summary: DailyBillingSummary = {
      evaluated: 0,
      charged: 0,
      skipped: 0,
      expired: 0,
      withoutSession: 0,
    };

    const due = await this.prisma.subscription.findMany({
      where: {
        status: SubscriptionStatus.active,
        nextChargeAt: { lte: now },
      },
      orderBy: { nextChargeAt: 'asc' },
      take: 100,
      select: {
        id: true,
        establishmentId: true,
        planId: true,
        periodicity: true,
        priceMinor: true,
        currency: true,
        currentPeriodEnd: true,
        pendingPlanId: true,
        pendingPlanEffectiveAt: true,
        cancelAtPeriodEnd: true,
        autoRenew: true,
        autoChargeConsentAt: true,
        autoChargeRevokedAt: true,
      },
    });

    for (const subscription of due) {
      summary.evaluated += 1;
      try {
        if (subscription.cancelAtPeriodEnd) {
          await this.prisma.subscription.update({
            where: { id: subscription.id },
            data: {
              status: SubscriptionStatus.expired,
              nextChargeAt: null,
              pendingPlanId: null,
              pendingPlanEffectiveAt: null,
              autoRenew: false,
            },
          });
          await this.logEvent(subscription.id, 'subscription_expired', null);
          await this.syncEstablishmentPlan(
            this.prisma,
            subscription.establishmentId,
            FREE_PLAN_ID,
          );
          summary.expired += 1;
          continue;
        }

        if (!subscription.currentPeriodEnd) {
          summary.skipped += 1;
          continue;
        }

        const periodStart = subscription.currentPeriodEnd;
        const periodicity = subscription.periodicity as Periodicity;
        const periodEnd = addPeriod(periodStart, periodicity);
        const applyPending =
          subscription.pendingPlanId !== null &&
          subscription.pendingPlanEffectiveAt !== null &&
          subscription.pendingPlanEffectiveAt.getTime() <= periodStart.getTime();
        const planForPeriod = applyPending
          ? subscription.pendingPlanId!
          : subscription.planId;
        const amountMinor =
          planForPeriod === FREE_PLAN_ID
            ? 0n
            : priceFor(planForPeriod, periodicity);

        let period = await this.prisma.subscriptionPeriod.findUnique({
          where: {
            subscriptionId_startsAt: {
              subscriptionId: subscription.id,
              startsAt: periodStart,
            },
          },
          select: { id: true },
        });

        if (!period) {
          try {
            period = await this.prisma.subscriptionPeriod.create({
              data: {
                subscriptionId: subscription.id,
                startsAt: periodStart,
                endsAt: periodEnd,
                dueAt: periodStart,
                amountMinor,
                currency: subscription.currency,
                status: SubscriptionPeriodStatus.pending,
              },
              select: { id: true },
            });
          } catch (error) {
            if (!isUniqueViolation(error)) throw error;
            period = await this.prisma.subscriptionPeriod.findUnique({
              where: {
                subscriptionId_startsAt: {
                  subscriptionId: subscription.id,
                  startsAt: periodStart,
                },
              },
              select: { id: true },
            });
          }
        }

        if (!period) {
          summary.skipped += 1;
          continue;
        }

        const existingCharge = await this.prisma.subscriptionCharge.findFirst({
          where: { periodId: period.id },
          select: { id: true },
        });
        if (existingCharge) {
          summary.skipped += 1;
          continue;
        }

        if (
          !subscription.autoRenew ||
          !hasAutoChargeConsent(subscription) ||
          amountMinor <= 0n
        ) {
          summary.withoutSession += 1;
          continue;
        }

        const reference = `sub_${randomUUID()}`;
        try {
          const session = await this.openCheckout(
            reference,
            amountMinor,
            subscription.currency,
            `Período ${periodStart.toISOString().slice(0, 10)}`,
          );
          await this.prisma.subscriptionCharge.create({
            data: {
              subscriptionId: subscription.id,
              periodId: period.id,
              attempt: 1,
              reference,
              amountMinor,
              currency: subscription.currency,
              checkoutSessionId: session.sessionId,
            },
          });
          await this.logEvent(subscription.id, 'daily_charge_opened', null, {
            periodId: period.id,
            reference,
          });
          summary.charged += 1;
        } catch (error) {
          if (isUniqueViolation(error)) {
            summary.skipped += 1;
            continue;
          }
          this.logger.raw.warn(
            {
              event: 'subscription_daily_charge_failed',
              subscriptionId: subscription.id,
              reason: error instanceof Error ? error.message : String(error),
            },
            'subscription_daily_charge_failed',
          );
          summary.withoutSession += 1;
        }
      } catch (error) {
        this.logger.raw.warn(
          {
            event: 'subscription_daily_failed',
            subscriptionId: subscription.id,
            reason: error instanceof Error ? error.message : String(error),
          },
          'subscription_daily_failed',
        );
        summary.skipped += 1;
      }
    }

    return summary;
  }

  private async applyPaidPeriod(
    tx: Prisma.TransactionClient,
    charge: WebhookRow,
    now: Date,
    touch: {
      providerRef: string | null;
      providerTransactionId: string;
      providerStatus: string;
    },
  ): Promise<void> {
    await tx.subscriptionPeriod.update({
      where: { id: charge.period_id! },
      data: { status: SubscriptionPeriodStatus.paid, paidAt: now },
    });
    await tx.subscriptionCharge.update({
      where: { id: charge.charge_id },
      data: {
        ...touch,
        status: SubscriptionChargeStatus.paid,
        confirmedAt: now,
      },
    });

    const startsAt = charge.period_starts_at!;
    const endsAt = charge.period_ends_at!;
    const applyPending =
      charge.pending_plan_id !== null &&
      charge.pending_plan_effective_at !== null &&
      charge.pending_plan_effective_at.getTime() <= startsAt.getTime();
    const appliedPlanId = applyPending
      ? charge.pending_plan_id!
      : charge.plan_id;
    const appliedFree = appliedPlanId === FREE_PLAN_ID;

    await tx.subscription.update({
      where: { id: charge.subscription_id },
      data: {
        planId: appliedPlanId,
        priceMinor: appliedFree
          ? 0n
          : priceFor(appliedPlanId, charge.periodicity as Periodicity),
        status: appliedFree
          ? SubscriptionStatus.expired
          : SubscriptionStatus.active,
        currentPeriodStart: startsAt,
        currentPeriodEnd: endsAt,
        nextChargeAt: appliedFree ? null : endsAt,
        pausedAt: null,
        ...(applyPending
          ? {
              pendingPlanId: null,
              pendingPlanEffectiveAt: null,
              cancelAtPeriodEnd: false,
            }
          : {}),
      },
    });

    await tx.subscriptionEvent.create({
      data: {
        subscriptionId: charge.subscription_id,
        type: 'payment_confirmed',
        actorUserId: null,
        metadata: {
          reference: charge.reference,
          periodId: charge.period_id,
          planId: appliedPlanId,
          amountMinor: charge.amount_minor.toString(),
        },
      },
    });

    // El plan de la sede sigue a la suscripción: solo un pago confirmado lo
    // mueve. La capacidad efectiva (eventos.gestionar, noticias.crear, …) se
    // resuelve desde `establishments.plan_id`, así que se sincroniza dentro de
    // la misma transacción que marca el período como pagado.
    await this.syncEstablishmentPlan(tx, charge.establishment_id, appliedPlanId);
  }

  private async applyPaidQuote(
    tx: Prisma.TransactionClient,
    charge: WebhookRow,
    now: Date,
    touch: {
      providerRef: string | null;
      providerTransactionId: string;
      providerStatus: string;
    },
  ): Promise<void> {
    const toPlanId = charge.to_plan_id!;

    await tx.subscriptionCharge.update({
      where: { id: charge.charge_id },
      data: {
        ...touch,
        status: SubscriptionChargeStatus.paid,
        confirmedAt: now,
      },
    });
    await tx.subscriptionQuote.update({
      where: { id: charge.quote_id! },
      data: { status: SubscriptionQuoteStatus.confirmed, confirmedAt: now },
    });
    await tx.subscription.update({
      where: { id: charge.subscription_id },
      data: {
        planId: toPlanId,
        priceMinor: priceFor(toPlanId, charge.periodicity as Periodicity),
        status: SubscriptionStatus.active,
        pausedAt: null,
        pendingPlanId: null,
        pendingPlanEffectiveAt: null,
        cancelAtPeriodEnd: false,
        ...(charge.current_period_end
          ? { nextChargeAt: charge.current_period_end }
          : {}),
      },
    });

    await tx.subscriptionEvent.create({
      data: {
        subscriptionId: charge.subscription_id,
        type: 'upgrade_applied',
        actorUserId: null,
        metadata: {
          reference: charge.reference,
          quoteId: charge.quote_id,
          planId: toPlanId,
          amountMinor: charge.amount_minor.toString(),
        },
      },
    });

    await this.syncEstablishmentPlan(tx, charge.establishment_id, toPlanId);
  }

  private confirmedResult(
    reference: string,
    planId: string,
  ): SubscriptionConfirmationResult {
    return {
      reference,
      chargeStatus: SubscriptionChargeStatus.paid,
      subscriptionStatus: SubscriptionStatus.active,
      appliedPlanId: requirePlan(planId).id,
      alreadyProcessed: false,
    };
  }

  private checkoutView(
    subscriptionId: string,
    charge: { id: string; reference: string },
    session: { sessionId: string; checkoutScriptUrl: string; testMode: boolean },
    amountMinor: bigint,
  ): SubscriptionCheckoutView {
    return {
      subscriptionId,
      chargeId: charge.id,
      reference: charge.reference,
      amountMinor: amountMinor.toString(),
      currency: DEFAULT_CURRENCY,
      checkout: {
        sessionId: session.sessionId,
        checkoutScriptUrl: session.checkoutScriptUrl,
        testMode: session.testMode,
      },
    };
  }

  private requireGateway(): NonNullable<AppConfigService['davipayConfig']> {
    const config = this.config.davipayConfig;
    if (!config) {
      throw new AppError(
        503,
        'SUBSCRIPTIONS_PAYMENTS_DISABLED',
        'El cobro de suscripciones no está habilitado.',
      );
    }
    return config;
  }

  private async openCheckout(
    reference: string,
    amountMinor: bigint,
    currency: string,
    description: string,
  ) {
    return this.gateway.createCheckoutSession({
      reference,
      amountMinor,
      currency,
      description,
      responseUrl: `${this.config.env.WEB_APP_URL}/suscripciones`,
      confirmationUrl: `${this.config.apiPublicUrl}/webhooks/davipay/subscriptions`,
    });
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
  private async syncEstablishmentPlan(
    client: PlanSyncClient,
    establishmentId: string,
    planId: string,
  ): Promise<void> {
    await client.establishment.update({
      where: { id: establishmentId },
      data: { planId: requirePlan(planId).id },
    });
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

/**
 * Precios de una oferta como strings decimales (unidad mínima). `null` cuando
 * el plan no se cobra (Free). Reutiliza el mismo criterio que el catálogo
 * privado para que ambas vistas coincidan.
 */
function toPlanPrices(
  prices: { monthly: bigint; quarterly: bigint; yearly: bigint } | null,
): { monthly: string; quarterly: string; yearly: string } | null {
  if (!prices) return null;
  return {
    monthly: prices.monthly.toString(),
    quarterly: prices.quarterly.toString(),
    yearly: prices.yearly.toString(),
  };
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

/**
 * Write surface needed to keep `establishments.plan_id` aligned with the
 * subscription. Both `PrismaService` and the interactive transaction client
 * satisfy it.
 */
interface PlanSyncClient {
  establishment: {
    update(args: {
      where: { id: string };
      data: { planId: string };
    }): Promise<unknown>;
  };
}

/** Row shape of the locked charge read in `handleConfirmation`. */
interface WebhookRow {
  charge_id: string;
  subscription_id: string;
  period_id: string | null;
  quote_id: string | null;
  charge_status: SubscriptionChargeStatus;
  provider_transaction_id: string | null;
  reference: string;
  amount_minor: bigint;
  currency: string;
  subscription_status: SubscriptionStatus;
  establishment_id: string;
  plan_id: string;
  periodicity: string;
  pending_plan_id: string | null;
  pending_plan_effective_at: Date | null;
  current_period_end: Date | null;
  paused_at: Date | null;
  period_starts_at: Date | null;
  period_ends_at: Date | null;
  to_plan_id: string | null;
}

/**
 * Prisma raises P2002 on a unique violation. Checked structurally so tests can
 * throw a plain object and the flow stays the same.
 */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/** The consent must be granted and not revoked afterwards. */
function hasAutoChargeConsent(subscription: {
  autoChargeConsentAt: Date | null;
  autoChargeRevokedAt: Date | null;
}): boolean {
  return (
    subscription.autoChargeConsentAt !== null &&
    (subscription.autoChargeRevokedAt === null ||
      subscription.autoChargeRevokedAt < subscription.autoChargeConsentAt)
  );
}
