import { randomUUID } from 'node:crypto';
import {
  SubscriptionChargeStatus,
  SubscriptionQuoteStatus,
  SubscriptionStatus,
  type SubscriptionQuote,
} from '@prisma/client';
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
  isUniqueViolation,
  logSubscriptionEvent,
  openCheckout,
  QUOTE_TTL_MS,
  requireGateway,
  requireSubscription,
  SUBSCRIPTION_INCLUDE,
  subscriptionView,
  type SubscriptionRecord,
} from './subscriptions.support';
import type {
  SubscriptionCheckoutView,
  SubscriptionView,
  UpgradeQuoteView,
} from './subscriptions.types';

type DavipayConfig = NonNullable<AppConfigService['davipayConfig']>;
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

    const created = await this.prisma.subscriptionQuote.create({
      data: {
        subscriptionId: subscription.id,
        fromPlanId: subscription.planId,
        toPlanId: target.id,
        amountMinor: quote.amountMinor,
        currency: subscription.currency,
        periodStart: cycle.start,
        periodEnd: cycle.end,
        remainingDays: quote.remainingDays,
        expiresAt: new Date(now.getTime() + QUOTE_TTL_MS),
        // The quote records the instant it was priced: the confirmation
        // re-derives the amount from this column, so neither the database
        // clock nor the time elapsed until confirming can move the price.
        createdAt: now,
      },
    });

    await logSubscriptionEvent(this.prisma, subscription.id, 'upgrade_quoted', actorId, {
      quoteId: created.id,
      toPlanId: target.id,
      amountMinor: quote.amountMinor.toString(),
      remainingDays: quote.remainingDays,
    });

    // One live quote per upgrade: two valid quotes for the same ascenso would
    // let the client open two checkouts for the same cycle.
    await this.closeStaleQuotes(subscription.id, created.id);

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

    const updated = await this.prisma.subscription.update({
      where: { id: subscription.id },
      data: {
        pendingPlanId: target.id,
        pendingPlanEffectiveAt: subscription.currentPeriodEnd,
        cancelAtPeriodEnd: target.id === FREE_PLAN_ID,
      },
      include: SUBSCRIPTION_INCLUDE,
    });

    await logSubscriptionEvent(this.prisma, subscription.id, 'downgrade_scheduled', actorId, {
      planId: target.id,
      effectiveAt: subscription.currentPeriodEnd.toISOString(),
      scheduledAt: now.toISOString(),
    });

    return subscriptionView(updated);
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

    const subscription = await requireSubscription(this.prisma, establishmentId);
    const gatewayConfig = requireGateway(this.config);
    const quote = await requireQuote(this.prisma, quoteId, subscription.id);

    if (quote.status === SubscriptionQuoteStatus.confirmed) {
      return replayConfirmedQuote(
        this.prisma,
        subscription.id,
        quote,
        gatewayConfig,
      );
    }

    await assertQuoteChargeable(this.prisma, subscription, quote, now);
    const target = requirePaidPlan(quote.toPlanId);

    // A second checkout for the same ascenso would let the venue pay twice for
    // one cycle: whoever already has a live attempt keeps it.
    await assertNoLiveUpgrade(this.prisma, subscription.id, quote);

    const reference = `sub_${randomUUID()}`;
    const session = await openCheckout(
      this.gateway,
      this.config,
      reference,
      quote.amountMinor,
      quote.currency,
      `Ascenso a ${target.name}`,
    );

    let charge: { id: string; reference: string };
    try {
      charge = await this.openUpgradeCharge(subscription, quote, reference, session, now);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      throw new AppError(
        409,
        'QUOTE_ALREADY_CONFIRMED',
        'La cotización ya fue confirmada.',
      );
    }

    await logSubscriptionEvent(this.prisma, subscription.id, 'upgrade_confirmed', actorId, {
      quoteId: quote.id,
      toPlanId: quote.toPlanId,
      amountMinor: quote.amountMinor.toString(),
      reference,
    });

    return checkoutView(
      subscription.id,
      charge,
      session,
      quote.amountMinor,
      quote.currency,
    );
  }

  /**
   * Expires the quotes the new one replaced. A stale quote that stays `pending`
   * is a second valid checkout for the same ascenso, and the venue could pay
   * the upgrade twice for one cycle.
   */
  private async closeStaleQuotes(subscriptionId: string, quoteId: string): Promise<void> {
    await this.prisma.subscriptionQuote.updateMany({
      where: {
        subscriptionId,
        status: SubscriptionQuoteStatus.pending,
        NOT: { id: quoteId },
      },
      data: { status: SubscriptionQuoteStatus.expired },
    });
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

  /**
   * One charge per quote, in the same transaction. The unique index on
   * `quote_id` serializes double clicks.
   *
   * Nothing is scheduled on the subscription here: an upgrade exists only once
   * the money is confirmed, so an unpaid attempt cannot overwrite the plan
   * change the venue scheduled for the end of its own cycle.
   */
  private async openUpgradeCharge(
    subscription: SubscriptionRecord,
    quote: SubscriptionQuote,
    reference: string,
    session: CheckoutSession,
    now: Date,
  ): Promise<{ id: string; reference: string }> {
    return this.prisma.$transaction(async (tx) => {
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

      return created;
    });
  }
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

/**
 * The quote can still be charged: it is inside its TTL, the subscription is
 * active, the cycle and the plan are the ones it was priced for, and the
 * amount matches what it recorded when it was quoted.
 */
async function assertQuoteChargeable(
  prisma: PrismaService,
  subscription: SubscriptionRecord,
  quote: SubscriptionQuote,
  now: Date,
): Promise<void> {
  await assertQuoteUsable(prisma, quote, now);

  if (subscription.status !== SubscriptionStatus.active) {
    throw new AppError(
      409,
      'SUBSCRIPTION_NOT_ACTIVE',
      'Solo una suscripción activa puede promover de plan.',
    );
  }

  assertQuoteMatchesContract(subscription, quote, now);
  assertQuoteAmountCurrent(
    subscription,
    quote,
    requirePaidPlan(quote.toPlanId).prices[subscription.periodicity as Periodicity],
  );
}

/**
 * A quote is only worth the cycle and the plan it was priced for.
 *
 * The amount is frozen at the pricing instant, so the honest failure modes
 * are genuine changes: the cycle it was priced for already ended (the prorate
 * no longer exists), the subscription moved to another cycle, or it is no
 * longer on the plan the quote upgrades from. Charging any of those would
 * take money for time the venue is not buying.
 */
function assertQuoteMatchesContract(
  subscription: SubscriptionRecord,
  quote: SubscriptionQuote,
  now: Date,
): void {
  if (quote.periodEnd.getTime() <= now.getTime()) {
    throw new AppError(
      409,
      'CYCLE_ALREADY_ENDED',
      'El ciclo cotizado ya terminó: el plan nuevo se contrata al renovar.',
    );
  }

  const sameCycle =
    subscription.currentPeriodStart?.getTime() === quote.periodStart.getTime() &&
    subscription.currentPeriodEnd?.getTime() === quote.periodEnd.getTime();
  if (!sameCycle || subscription.planId !== quote.fromPlanId) {
    throw new AppError(
      409,
      'QUOTE_OUTDATED',
      'La cotización ya no coincide con el ciclo. Vuelve a cotizar.',
    );
  }
}

/** A quote past its TTL is marked expired before answering 409. */
async function assertQuoteUsable(
  prisma: PrismaService,
  quote: SubscriptionQuote,
  now: Date,
): Promise<void> {
  if (
    quote.status !== SubscriptionQuoteStatus.pending ||
    quote.expiresAt.getTime() <= now.getTime()
  ) {
    await prisma.subscriptionQuote.update({
      where: { id: quote.id },
      data: { status: SubscriptionQuoteStatus.expired },
    });
    throw new AppError(
      409,
      'QUOTE_EXPIRED',
      'La cotización caducó. Vuelve a cotizar el ascenso.',
    );
  }
}

/**
 * The stored amount must still match the cycle: a quote priced on an older
 * period cannot be charged.
 *
 * The recomputation uses the instant the quote was priced (`createdAt`), not
 * the confirmation clock: prorating again with the wall clock would shrink
 * the amount with every minute between quoting and confirming and turn a
 * still-valid quote into `QUOTE_OUTDATED`.
 */
function assertQuoteAmountCurrent(
  subscription: SubscriptionRecord,
  quote: SubscriptionQuote,
  targetPriceMinor: bigint,
): void {
  const expected = quoteRemainingCycle({
    currentPriceMinor: subscription.priceMinor,
    targetPriceMinor,
    periodStart: quote.periodStart,
    periodEnd: quote.periodEnd,
    now: quote.createdAt,
  });
  if (expected.amountMinor !== quote.amountMinor) {
    throw new AppError(
      409,
      'QUOTE_OUTDATED',
      'La cotización ya no coincide con el ciclo. Vuelve a cotizar.',
    );
  }
}

/**
 * One open checkout per ascenso: two quotes for the same cycle must not let the
 * venue pay twice. The live attempt keeps its session; the other quote has to
 * wait until it is resolved or expires.
 *
 * Only attempts of the same cycle block: an unpaid session left behind by a
 * previous cycle must not freeze the ascenso the venue is quoting now.
 */
async function assertNoLiveUpgrade(
  prisma: PrismaService,
  subscriptionId: string,
  quote: SubscriptionQuote,
): Promise<void> {
  const live = await prisma.subscriptionCharge.findFirst({
    where: {
      subscriptionId,
      status: SubscriptionChargeStatus.pending,
      quoteId: { not: null },
      NOT: { quoteId: quote.id },
      quote: { periodStart: quote.periodStart, periodEnd: quote.periodEnd },
    },
    select: { id: true },
  });
  if (live) {
    throw new AppError(
      409,
      'UPGRADE_ALREADY_IN_PROGRESS',
      'Ya hay un ascenso con el pago abierto. Termínalo o espera a que caduque.',
    );
  }
}

/** Quote of this subscription or 404. */
async function requireQuote(
  prisma: PrismaService,
  quoteId: string,
  subscriptionId: string,
): Promise<SubscriptionQuote> {
  const quote = await prisma.subscriptionQuote.findFirst({
    where: { id: quoteId, subscriptionId },
  });
  if (!quote) {
    throw new AppError(404, 'QUOTE_NOT_FOUND', 'La cotización no existe.');
  }
  return quote;
}

/**
 * Repeating a confirmation returns the *live* session already opened for the
 * quote instead of charging twice. A session whose payment was already decided
 * is never handed back: returning a rejected checkout invites the venue to pay
 * again on a charge that can no longer be applied, and returning a paid one
 * would take the money twice.
 */
async function replayConfirmedQuote(
  prisma: PrismaService,
  subscriptionId: string,
  quote: SubscriptionQuote,
  gatewayConfig: DavipayConfig,
): Promise<SubscriptionCheckoutView> {
  const charge = await prisma.subscriptionCharge.findUnique({
    where: { quoteId: quote.id },
    select: {
      id: true,
      reference: true,
      checkoutSessionId: true,
      status: true,
    },
  });

  if (charge === null || charge.checkoutSessionId === null) {
    throw new AppError(
      409,
      'QUOTE_ALREADY_CONFIRMED',
      'La cotización ya fue confirmada.',
    );
  }

  if (charge.status === SubscriptionChargeStatus.paid) {
    throw new AppError(
      409,
      'QUOTE_ALREADY_APPLIED',
      'La cotización ya se pagó y el plan está aplicado.',
    );
  }

  if (charge.status !== SubscriptionChargeStatus.pending) {
    throw new AppError(
      409,
      'QUOTE_NOT_PAYABLE',
      'El cobro de la cotización no se completó. Vuelve a cotizar el ascenso.',
    );
  }

  return checkoutView(
    subscriptionId,
    charge,
    {
      sessionId: charge.checkoutSessionId,
      checkoutScriptUrl: gatewayConfig.checkoutScriptUrl,
      testMode: gatewayConfig.testMode,
    },
    quote.amountMinor,
    quote.currency,
  );
}
