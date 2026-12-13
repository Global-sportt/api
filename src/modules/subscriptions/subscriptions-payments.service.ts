import { randomUUID } from 'node:crypto';
import {
  SubscriptionChargeStatus,
  SubscriptionPeriodStatus,
  SubscriptionStatus,
  type Prisma,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { AppConfigService } from '@/config/app-config.service';
import type { PaymentGateway } from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
import { addPeriod } from './billing-cycle';
import { DEFAULT_CURRENCY, requirePaidPlan, type Periodicity } from './plan-catalog';
import {
  checkoutView,
  isUniqueViolation,
  logSubscriptionEvent,
  openCheckout,
  requireGateway,
  requireSubscription,
  type SubscriptionRecord,
} from './subscriptions.support';
import type { SubscriptionCheckoutView } from './subscriptions.types';

type DavipayConfig = NonNullable<AppConfigService['davipayConfig']>;
type PayablePeriod = {
  id: string;
  amountMinor: bigint;
  currency: string;
  startsAt: Date;
};
type LatestCharge = {
  id: string;
  reference: string;
  status: SubscriptionChargeStatus;
  attempt: number;
  checkoutSessionId: string | null;
};

/**
 * Cobros de la suscripción: el primer contrato y las sesiones de pago de un
 * período pendiente.
 *
 * Abrir sesión nunca cobra ni mueve el plan: deja una fila `pending` con su
 * referencia para que el webhook del gateway la confirme. Una sesión viva se
 * reutiliza; tras un rechazo definitivo se abre el siguiente intento sobre el
 * mismo período, cosa que el job diario no hace.
 */
export class SubscriptionPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly gateway: PaymentGateway,
  ) {}

  /**
   * `POST .../subscription`: first contract. Opens a checkout session for the
   * first period; the plan stays Free until the gateway confirms the payment.
   *
   * A venue whose subscription expired contracts again on the same row: the
   * establishment keeps one subscription, so the expired one is reopened
   * instead of answering `SUBSCRIPTION_ALREADY_EXISTS` forever.
   */
  async start(
    establishmentId: string,
    actorId: string,
    input: { planId: string; periodicity: Periodicity },
    now: Date = new Date(),
  ): Promise<SubscriptionCheckoutView> {
    const plan = requirePaidPlan(input.planId);
    const priceMinor = plan.prices[input.periodicity];
    requireGateway(this.config);
    const reusable = await this.findContractable(establishmentId);

    const periodEnd = addPeriod(now, input.periodicity);
    const reference = `sub_${randomUUID()}`;
    const session = await openCheckout(
      this.gateway,
      this.config,
      reference,
      priceMinor,
      DEFAULT_CURRENCY,
      `Plan ${plan.name} · ${input.periodicity}`,
    );

    try {
      const created = await this.createFirstContract(establishmentId, {
        reusableId: reusable?.id ?? null,
        planId: plan.id,
        periodicity: input.periodicity,
        priceMinor,
        now,
        periodEnd,
        reference,
        checkoutSessionId: session.sessionId,
      });

      await logSubscriptionEvent(
        this.prisma,
        created.subscriptionId,
        'subscription_started',
        actorId,
        {
          planId: plan.id,
          periodicity: input.periodicity,
          reference: created.charge.reference,
        },
      );

      return checkoutView(
        created.subscriptionId,
        created.charge,
        session,
        priceMinor,
        DEFAULT_CURRENCY,
      );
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
    const subscription = await requireSubscription(this.prisma, establishmentId);
    const gatewayConfig = requireGateway(this.config);

    if (subscription.status === SubscriptionStatus.expired) {
      throw new AppError(
        409,
        'SUBSCRIPTION_EXPIRED',
        'La suscripción terminó. Contrata un plan de nuevo.',
      );
    }

    const period = await this.findPayablePeriod(subscription.id);
    const latest = await this.findLatestCharge(period.id);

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
      return checkoutView(
        subscription.id,
        { id: latest.id, reference: latest.reference },
        {
          sessionId: latest.checkoutSessionId,
          checkoutScriptUrl: gatewayConfig.checkoutScriptUrl,
          testMode: gatewayConfig.testMode,
        },
        period.amountMinor,
        period.currency,
      );
    }

    return this.openNextAttempt(subscription, period, latest, actorId, now, gatewayConfig);
  }

  /** A venue holds one subscription: a second `start` answers 409 before charging. */
  private async assertNoSubscription(establishmentId: string): Promise<void> {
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
  }

  /**
   * One subscription per venue. An expired one can be contracted again (the
   * same row is reopened); anything else answers 409 before charging.
   */
  private async findContractable(
    establishmentId: string,
  ): Promise<{ id: string } | null> {
    const existing = await this.prisma.subscription.findUnique({
      where: { establishmentId },
      select: { id: true, status: true },
    });
    if (!existing) return null;
    if (existing.status === SubscriptionStatus.expired) {
      return { id: existing.id };
    }
    throw new AppError(
      409,
      'SUBSCRIPTION_ALREADY_EXISTS',
      'La sede ya tiene una suscripción. Usa la sesión de pago o el cambio de plan.',
    );
  }

  /**
   * Subscription, first period and first charge in one transaction: without the
   * charge the session would be untraceable and the webhook would 404.
   *
   * Re-contracting reopens the expired row and closes whatever period the old
   * contract left open, so the new period is the one the venue owes.
   */
  private async createFirstContract(
    establishmentId: string,
    input: {
      reusableId: string | null;
      planId: string;
      periodicity: Periodicity;
      priceMinor: bigint;
      now: Date;
      periodEnd: Date;
      reference: string;
      checkoutSessionId: string;
    },
  ): Promise<{ subscriptionId: string; charge: { id: string; reference: string } }> {
    return this.prisma.$transaction(async (tx) => {
      const subscription =
        input.reusableId === null
          ? await tx.subscription.create({
              data: {
                establishmentId,
                planId: input.planId,
                status: SubscriptionStatus.pending_payment,
                periodicity: input.periodicity,
                priceMinor: input.priceMinor,
                currency: DEFAULT_CURRENCY,
                nextChargeAt: input.periodEnd,
              },
              select: { id: true },
            })
          : await reopenExpiredContract(tx, input.reusableId, input);

      const period = await tx.subscriptionPeriod.create({
        data: {
          subscriptionId: subscription.id,
          startsAt: input.now,
          endsAt: input.periodEnd,
          dueAt: input.now,
          amountMinor: input.priceMinor,
          currency: DEFAULT_CURRENCY,
          planId: input.planId,
          status: SubscriptionPeriodStatus.pending,
        },
        select: { id: true },
      });

      const charge = await tx.subscriptionCharge.create({
        data: {
          subscriptionId: subscription.id,
          periodId: period.id,
          attempt: 1,
          reference: input.reference,
          amountMinor: input.priceMinor,
          currency: DEFAULT_CURRENCY,
          checkoutSessionId: input.checkoutSessionId,
        },
        select: { id: true, reference: true },
      });

      return { subscriptionId: subscription.id, charge };
    });
  }

  /** Oldest period still owed: `pending` or `failed`. */
  private async findPayablePeriod(subscriptionId: string): Promise<PayablePeriod> {
    const period = await this.prisma.subscriptionPeriod.findFirst({
      where: {
        subscriptionId,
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

    return period;
  }

  private async findLatestCharge(periodId: string): Promise<LatestCharge | null> {
    return this.prisma.subscriptionCharge.findFirst({
      where: { periodId },
      orderBy: { attempt: 'desc' },
      select: {
        id: true,
        reference: true,
        status: true,
        attempt: true,
        checkoutSessionId: true,
      },
    });
  }

  /**
   * Next attempt on the same period. `(period, attempt)` is unique, so a
   * concurrent request that wins the insert hands its session to this one.
   */
  private async openNextAttempt(
    subscription: SubscriptionRecord,
    period: PayablePeriod,
    latest: LatestCharge | null,
    actorId: string,
    now: Date,
    gatewayConfig: DavipayConfig,
  ): Promise<SubscriptionCheckoutView> {
    const attempt = (latest?.attempt ?? 0) + 1;
    const reference = `sub_${randomUUID()}`;
    const session = await openCheckout(
      this.gateway,
      this.config,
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

      await logSubscriptionEvent(
        this.prisma,
        subscription.id,
        'payment_session_created',
        actorId,
        {
          periodId: period.id,
          attempt,
          reference,
          now: now.toISOString(),
        },
      );

      return checkoutView(
        subscription.id,
        charge,
        session,
        period.amountMinor,
        period.currency,
      );
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;

      const raced = await this.prisma.subscriptionCharge.findFirst({
        where: { periodId: period.id, attempt },
        select: { id: true, reference: true, checkoutSessionId: true },
      });
      if (raced?.checkoutSessionId) {
        return checkoutView(
          subscription.id,
          raced,
          {
            sessionId: raced.checkoutSessionId,
            checkoutScriptUrl: gatewayConfig.checkoutScriptUrl,
            testMode: gatewayConfig.testMode,
          },
          period.amountMinor,
          period.currency,
        );
      }
      throw error;
    }
  }
}

/** Datos de un contrato nuevo que reabre una suscripción vencida. */
type ContractOpening = {
  planId: string;
  periodicity: Periodicity;
  priceMinor: bigint;
  periodEnd: Date;
};

/**
 * Reabre la suscripción vencida para un contrato nuevo, dentro de la
 * transacción de quien llama: el plan, la periodicidad y el precio son los del
 * alta y los períodos que el contrato anterior dejó abiertos dejan de deberse.
 */
async function reopenExpiredContract(
  tx: Prisma.TransactionClient,
  subscriptionId: string,
  input: ContractOpening,
): Promise<{ id: string }> {
  const subscription = await tx.subscription.update({
    where: { id: subscriptionId },
    data: {
      planId: input.planId,
      status: SubscriptionStatus.pending_payment,
      periodicity: input.periodicity,
      priceMinor: input.priceMinor,
      currency: DEFAULT_CURRENCY,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      nextChargeAt: input.periodEnd,
      autoRenew: true,
      cancelAtPeriodEnd: false,
      pendingPlanId: null,
      pendingPlanEffectiveAt: null,
      pausedAt: null,
      lastFailureAt: null,
    },
    select: { id: true },
  });

  await tx.subscriptionPeriod.updateMany({
    where: {
      subscriptionId: subscription.id,
      status: {
        in: [SubscriptionPeriodStatus.pending, SubscriptionPeriodStatus.failed],
      },
    },
    data: { status: SubscriptionPeriodStatus.skipped },
  });

  return subscription;
}
