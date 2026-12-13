import { SubscriptionStatus, type SubscriptionQuote } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { AppConfigService } from '@/config/app-config.service';
import type { PaymentGateway } from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
import { quoteRemainingCycle } from './billing-cycle';
import {
  FREE_PLAN_ID,
  isUpgrade,
  requirePaidPlan,
  requirePlan,
  type Periodicity,
} from './plan-catalog';
import {
  checkoutView,
  emptySubscriptionView,
  logSubscriptionEvent,
  openCheckout,
  QUOTE_TTL_MS,
  requireGateway,
  requireSubscription,
  SUBSCRIPTION_INCLUDE,
  subscriptionView,
  type SubscriptionRecord,
} from './subscriptions.support';
import {
  claimUpgradeAttempt,
  createUpgradeQuote,
  releaseUpgradeClaim,
  saveUpgradeSession,
} from './subscriptions-upgrade-claim';
import type {
  SubscriptionCheckoutView,
  SubscriptionView,
  UpgradeQuoteView,
} from './subscriptions.types';

type CheckoutSession = { sessionId: string; checkoutScriptUrl: string; testMode: boolean };

/**
 * Ciclo de vida de la suscripción y cambio de plan: la vista vigente, la
 * cotización del ascenso, el descenso programado y la confirmación de la
 * cotización.
 *
 * Ninguno de los tres últimos mueve el plan: solo un pago confirmado por el
 * gateway lo hace. La cotización caduca (los precios no viven en el cliente) y
 * el descenso se agenda para el siguiente ciclo, salvo bajar a Free, que además
 * cancela la renovación.
 *
 * Cada escritura va en su propia transacción local junto con su evento. El
 * ascenso se reclama antes de la pasarela y la llamada al proveedor ocurre
 * fuera de la transacción: el lock cubre el estado, no la latencia de la red.
 */
export class SubscriptionLifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly gateway: PaymentGateway,
  ) {}

  /** `GET /establishments/:id/subscription`: current plan and short history. */
  async getCurrent(establishmentId: string): Promise<SubscriptionView> {
    const subscription = await this.prisma.subscription.findUnique({
      where: { establishmentId },
      include: SUBSCRIPTION_INCLUDE,
    });

    if (!subscription) {
      return emptySubscriptionView(establishmentId);
    }

    return subscriptionView(subscription);
  }

  /**
   * `POST .../upgrade-quote`: quotes the pro-rated difference for the rest of
   * the cycle. It never charges: the client must confirm the quote explicitly.
   *
   * Cotización, expiración de las anteriores y evento se escriben en una sola
   * transacción, serializada con las confirmaciones que reclaman el mismo
   * ciclo: una cotización nueva no puede colarse entre la revalidación y el
   * reclamo de una confirmación en curso.
   */
  async quoteUpgrade(
    establishmentId: string,
    actorId: string,
    planId: string,
    now: Date = new Date(),
  ): Promise<UpgradeQuoteView> {
    const subscription = await this.requireActiveSubscription(establishmentId);
    const target = requirePaidPlan(planId);

    if (!isUpgrade(subscription.planId, target.id)) {
      throw new AppError(
        409,
        'NOT_AN_UPGRADE',
        'El plan objetivo no es superior al contratado. Usa el descenso.',
      );
    }

    const cycle = requireCurrentCycle(subscription);
    const quote = quoteRemainingCycle({
      currentPriceMinor: subscription.priceMinor,
      targetPriceMinor: target.prices[subscription.periodicity as Periodicity],
      periodStart: cycle.start,
      periodEnd: cycle.end,
      now,
    });

    if (quote.remainingDays <= 0) {
      throw new AppError(
        409,
        'CYCLE_ALREADY_ENDED',
        'El ciclo ya terminó: el plan nuevo se contrata al renovar.',
      );
    }

    const created = await createUpgradeQuote(this.prisma, {
      subscriptionId: subscription.id,
      actorId,
      fromPlanId: subscription.planId,
      toPlanId: target.id,
      amountMinor: quote.amountMinor,
      currency: subscription.currency,
      periodStart: cycle.start,
      periodEnd: cycle.end,
      remainingDays: quote.remainingDays,
      expiresAt: new Date(now.getTime() + QUOTE_TTL_MS),
      // El instante exacto de prorrateo se persiste en `createdAt`: la
      // confirmación vuelve a él y el importe no se mueve por esperar.
      pricedAt: now,
    });

    return quoteView(created);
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
    const subscription = await this.requireActiveSubscription(
      establishmentId,
      'Solo una suscripción activa puede programar un descenso.',
    );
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

    // El cambio y su evento comparten transacción: no queda programado un
    // descenso sin el rastro de quién lo pidió.
    const updated = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.subscription.update({
        where: { id: subscription.id },
        data: {
          pendingPlanId: target.id,
          pendingPlanEffectiveAt: subscription.currentPeriodEnd,
          cancelAtPeriodEnd: target.id === FREE_PLAN_ID,
        },
        include: SUBSCRIPTION_INCLUDE,
      });

      await logSubscriptionEvent(tx, subscription.id, 'downgrade_scheduled', actorId, {
        planId: target.id,
        effectiveAt: subscription.currentPeriodEnd?.toISOString() ?? '',
        scheduledAt: now.toISOString(),
      });

      return changed;
    });

    return subscriptionView(updated);
  }

  /**
   * `POST .../upgrade`: turns a quote into a charge. It requires the explicit
   * `confirmed: true` and never applies the plan here: the webhook does that
   * once the provider confirms the money.
   *
   * El intento se reclama por (suscripción, ciclo) antes de la pasarela: dos
   * solicitudes del mismo ascenso no abren dos sesiones externas y la última no
   * puede sobrescribir el estado que dejó la otra.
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

    const subscription = await requireSubscription(this.prisma, establishmentId);
    const gatewayConfig = requireGateway(this.config);
    const claim = await claimUpgradeAttempt(this.prisma, {
      subscriptionId: subscription.id,
      actorId,
      quoteId,
      now,
    });

    if (claim.kind === 'replay') {
      return checkoutView(
        subscription.id,
        claim.charge,
        sessionView(claim.charge.checkoutSessionId, gatewayConfig),
        claim.quote.amountMinor,
        claim.quote.currency,
      );
    }

    const target = requirePaidPlan(claim.quote.toPlanId);
    let session: CheckoutSession;
    try {
      // El proveedor queda fuera de la transacción: el lock solo cubre la
      // reclamación, no la latencia de la red.
      session = await openCheckout(
        this.gateway,
        this.config,
        claim.charge.reference,
        claim.quote.amountMinor,
        claim.quote.currency,
        `Ascenso a ${target.name}`,
      );
    } catch (error) {
      // Un checkout que no se abrió no puede gastar la cotización: se libera el
      // reclamo para que el venue pueda reintentar.
      await releaseUpgradeClaim(this.prisma, {
        ...claim.charge,
        quoteId: claim.quote.id,
        subscriptionId: subscription.id,
        periodStart: claim.quote.periodStart,
      });
      throw error;
    }

    const sessionId = await saveUpgradeSession(
      this.prisma,
      claim.charge.id,
      session.sessionId,
    );

    return checkoutView(
      subscription.id,
      claim.charge,
      { ...session, sessionId },
      claim.quote.amountMinor,
      claim.quote.currency,
    );
  }

  /** Subscription of the establishment, active or 409. */
  private async requireActiveSubscription(
    establishmentId: string,
    message = 'Solo una suscripción activa puede promover de plan.',
  ): Promise<SubscriptionRecord> {
    const subscription = await requireSubscription(this.prisma, establishmentId);
    if (subscription.status !== SubscriptionStatus.active) {
      throw new AppError(409, 'SUBSCRIPTION_NOT_ACTIVE', message);
    }
    return subscription;
  }
}

/** Sesión ya abierta de una cotización confirmada, con la configuración vigente. */
function sessionView(
  sessionId: string,
  gatewayConfig: NonNullable<AppConfigService['davipayConfig']>,
): CheckoutSession {
  return {
    sessionId,
    checkoutScriptUrl: gatewayConfig.checkoutScriptUrl,
    testMode: gatewayConfig.testMode,
  };
}

/** Vista pública de la cotización recién creada. */
function quoteView(quote: SubscriptionQuote): UpgradeQuoteView {
  return {
    id: quote.id,
    fromPlanId: quote.fromPlanId,
    toPlanId: quote.toPlanId,
    amountMinor: quote.amountMinor.toString(),
    currency: quote.currency,
    remainingDays: quote.remainingDays,
    periodStart: quote.periodStart.toISOString(),
    periodEnd: quote.periodEnd.toISOString(),
    expiresAt: quote.expiresAt.toISOString(),
  };
}

/** Both ends of the contracted cycle or 409: without a period there is no prorate. */
function requireCurrentCycle(
  subscription: SubscriptionRecord,
): { start: Date; end: Date } {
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
  return { start: subscription.currentPeriodStart, end: subscription.currentPeriodEnd };
}
