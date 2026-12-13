import {
  SubscriptionChargeStatus,
  SubscriptionPeriodStatus,
  SubscriptionQuoteStatus,
  SubscriptionStatus,
  type Prisma,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import { AppConfigService } from '@/config/app-config.service';
import type { GatewayConfirmation } from '@/modules/card-payments/gateway/davipay.protocol';
import type { PaymentGateway } from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  effectivePlanId,
  FREE_PLAN_ID,
  priceFor,
  requirePlan,
  type Periodicity,
} from './plan-catalog';
import {
  requireGateway,
  syncEstablishmentPlan,
  type ChargeTouch,
  type WebhookRow,
} from './subscriptions.support';
import type { SubscriptionConfirmationResult } from './subscriptions.types';

/**
 * Gateway outcome each settled charge status is bound to: once a charge has
 * one of these, the same transaction can only confirm it again.
 */
const SETTLED_GATEWAY_STATUS: Partial<
  Record<SubscriptionChargeStatus, GatewayConfirmation['status']>
> = {
  [SubscriptionChargeStatus.paid]: 'approved',
  [SubscriptionChargeStatus.paid_unmatched]: 'approved',
  [SubscriptionChargeStatus.declined]: 'declined',
  [SubscriptionChargeStatus.failed]: 'failed',
};

/**
 * Confirmación del gateway (webhook de DaviPay).
 *
 * La firma la verifica el adaptador antes de llegar aquí. El cobro se lee con
 * `FOR UPDATE` dentro de la transacción, así que un webhook reintentado se
 * reconoce en vez de aplicarse dos veces. Solo un pago aprobado mueve el plan;
 * `pending` no pausa nada y un rechazo definitivo pausa la suscripción y deja la
 * sede en Free.
 */
export class SubscriptionConfirmationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly logger: AppLogger,
    private readonly gateway: PaymentGateway,
  ) {}

  /**
   * Gateway confirmation. The signature is verified by the gateway adapter
   * before this method; the charge row is locked inside the transaction so a
   * retried webhook is acknowledged instead of applied twice.
   */
  async handleConfirmation(
    payload: Record<string, unknown>,
    now: Date = new Date(),
  ): Promise<SubscriptionConfirmationResult> {
    const gatewayConfig = requireGateway(this.config);
    const confirmation = this.gateway.parseConfirmation(payload);

    // Live mode never applies a sandbox payment: the provider flags them with
    // `x_test_request` and a test approval would hand out a paid plan for free.
    if (confirmation.test && !gatewayConfig.testMode) {
      throw new AppError(
        400,
        'GATEWAY_TEST_TRANSACTION',
        'Transacción de pruebas recibida en un entorno real.',
      );
    }

    // The signature does not cover the invoice nor the result, so the previous
    // checks only prove "someone signed this transaction". The provider's own
    // record is asked before touching the charge: if the result cannot be
    // authenticated the call throws (retryable, no mutation) and the period,
    // the plan and the venue stay exactly as they were.
    await this.gateway.verifyConfirmation(confirmation);

    return this.prisma.$transaction(async (tx) => {
      const charge = await lockCharge(tx, confirmation.reference);
      assertTransactionMatchesCharge(charge, confirmation);
      await assertTransactionNotReplayed(tx, charge, confirmation);

      if (
        charge.provider_transaction_id !== null &&
        !resolvesPendingCharge(charge, confirmation)
      ) {
        return this.repeatConfirmation(charge, confirmation);
      }
      if (confirmation.status === 'approved') {
        return this.applyApproval(tx, charge, confirmation, now);
      }
      if (confirmation.status === 'pending') {
        return this.applyPending(tx, charge, confirmation);
      }
      return this.applyRejection(tx, charge, confirmation, now);
    });
  }

  /**
   * The charge already carries a provider transaction: same transaction is a
   * retry (acknowledged), a different one reuses our reference and is refused.
   */
  private repeatConfirmation(
    charge: WebhookRow,
    confirmation: GatewayConfirmation,
  ): SubscriptionConfirmationResult {
    if (charge.provider_transaction_id === confirmation.providerTransactionId) {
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

  /** Approved payment: period or upgrade, unless the amount does not match. */
  private async applyApproval(
    tx: Prisma.TransactionClient,
    charge: WebhookRow,
    confirmation: GatewayConfirmation,
    now: Date,
  ): Promise<SubscriptionConfirmationResult> {
    const amountMatches =
      confirmation.amountMinor === null ||
      (confirmation.amountMinor === charge.amount_minor &&
        (confirmation.currency === null ||
          confirmation.currency === charge.currency));

    const touch = touchOf(confirmation);

    if (!amountMatches) {
      await tx.subscriptionCharge.update({
        where: { id: charge.charge_id },
        data: {
          ...touch,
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
      const appliedPlanId = await this.applyPaidPeriod(tx, charge, now, touch);
      return paidResult(confirmation.reference, appliedPlanId);
    }

    if (charge.quote_id && charge.to_plan_id) {
      await this.applyPaidQuote(tx, charge, now, touch);
      return paidResult(confirmation.reference, charge.to_plan_id);
    }

    throw new AppError(
      409,
      'SUBSCRIPTION_CHARGE_UNLINKED',
      'El cobro no está ligado a un período ni a una cotización.',
    );
  }

  /** `pending`: the provider has not decided; the plan does not move. */
  private async applyPending(
    tx: Prisma.TransactionClient,
    charge: WebhookRow,
    confirmation: GatewayConfirmation,
  ): Promise<SubscriptionConfirmationResult> {
    await tx.subscriptionCharge.update({
      where: { id: charge.charge_id },
      data: { ...touchOf(confirmation), status: SubscriptionChargeStatus.pending },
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

  /**
   * Declined or failed: definitive. Pause and fall back to Free limits — the
   * venue cannot keep the paid plan without confirmed money.
   */
  private async applyRejection(
    tx: Prisma.TransactionClient,
    charge: WebhookRow,
    confirmation: GatewayConfirmation,
    now: Date,
  ): Promise<SubscriptionConfirmationResult> {
    const rejected =
      confirmation.status === 'declined'
        ? SubscriptionChargeStatus.declined
        : SubscriptionChargeStatus.failed;

    await tx.subscriptionCharge.update({
      where: { id: charge.charge_id },
      data: { ...touchOf(confirmation), status: rejected },
    });
    if (charge.period_id) {
      await tx.subscriptionPeriod.update({
        where: { id: charge.period_id },
        data: { status: SubscriptionPeriodStatus.failed },
      });
    }

    // A rejected *upgrade* is not a payment failure of the subscription: the
    // venue keeps the plan it is paying for. What must not survive is the
    // scheduled change and the quote, or the next renewal would apply a plan
    // nobody paid for.
    if (charge.quote_id) {
      return this.rejectUpgrade(tx, charge, confirmation, rejected);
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

    await syncEstablishmentPlan(tx, charge.establishment_id, FREE_PLAN_ID);

    return {
      reference: confirmation.reference,
      chargeStatus: rejected,
      subscriptionStatus: pausedStatus,
      appliedPlanId: FREE_PLAN_ID,
      alreadyProcessed: false,
    };
  }

  /**
   * Rejected upgrade: the charge and the quote die, the scheduled change is
   * dropped and the subscription keeps the plan it already pays for.
   *
   * Downgrading the venue here would punish it for a failed upgrade it never
   * had, and leaving `pendingPlanId` behind would promote it on the next
   * renewal without a payment.
   */
  private async rejectUpgrade(
    tx: Prisma.TransactionClient,
    charge: WebhookRow,
    confirmation: GatewayConfirmation,
    rejected: SubscriptionChargeStatus,
  ): Promise<SubscriptionConfirmationResult> {
    await tx.subscriptionQuote.update({
      where: { id: charge.quote_id! },
      data: { status: SubscriptionQuoteStatus.expired },
    });
    await tx.subscription.update({
      where: { id: charge.subscription_id },
      data: { pendingPlanId: null, pendingPlanEffectiveAt: null },
    });
    await tx.subscriptionEvent.create({
      data: {
        subscriptionId: charge.subscription_id,
        type: 'upgrade_rejected',
        actorUserId: null,
        metadata: {
          reference: confirmation.reference,
          providerStatus: confirmation.rawStatus,
        },
      },
    });

    return {
      reference: confirmation.reference,
      chargeStatus: rejected,
      subscriptionStatus: charge.subscription_status,
      appliedPlanId: effectivePlanId(
        charge.subscription_status,
        charge.plan_id,
      ),
      alreadyProcessed: false,
    };
  }

  /**
   * Approved period: the period is paid, the subscription moves to the plan of
   * that period (a scheduled change applies if it was due) and the venue's plan
   * follows in the same transaction.
   */
  private async applyPaidPeriod(
    tx: Prisma.TransactionClient,
    charge: WebhookRow,
    now: Date,
    touch: ChargeTouch,
  ): Promise<string> {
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
    const pendingDue =
      charge.pending_plan_id !== null &&
      charge.pending_plan_effective_at !== null &&
      charge.pending_plan_effective_at.getTime() <= startsAt.getTime();
    // The plan of the period is the one it was priced for. Falling back to the
    // subscription's plan (or its scheduled change) is only for periods created
    // before the column existed, or for a period whose plan was not recorded.
    const appliedPlanId =
      charge.period_plan_id ??
      (pendingDue ? charge.pending_plan_id! : charge.plan_id);
    const appliedFree = appliedPlanId === FREE_PLAN_ID;
    const pendingConsumed = pendingDue && appliedPlanId === charge.pending_plan_id;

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
        ...(pendingConsumed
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

    await syncEstablishmentPlan(tx, charge.establishment_id, appliedPlanId);

    return appliedPlanId;
  }

  /** Approved upgrade: the quote is confirmed and the plan applies now. */
  private async applyPaidQuote(
    tx: Prisma.TransactionClient,
    charge: WebhookRow,
    now: Date,
    touch: ChargeTouch,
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
        // A late approval (the cycle already ended, or a subscription with no
        // period at all) still has to be billed: anchoring the next charge at
        // the confirmation instant avoids an active plan that never charges.
        nextChargeAt: charge.current_period_end ?? now,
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

    await syncEstablishmentPlan(tx, charge.establishment_id, toPlanId);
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
}

/**
 * The signed transaction must be *this* charge: the gateway reference stored in
 * the charge has to be the one in the signed payload, and a charge whose money
 * is already settled cannot change state with the same transaction. Without
 * this, a valid signature over a transaction from another invoice (or an
 * `Aceptada` replayed as `Rechazada`) would move the plan.
 */
function assertTransactionMatchesCharge(
  charge: WebhookRow,
  confirmation: GatewayConfirmation,
): void {
  const sameProviderRef =
    charge.charge_provider_ref === null ||
    confirmation.providerRef === null ||
    charge.charge_provider_ref === confirmation.providerRef;
  if (!sameProviderRef) {
    throw new AppError(
      409,
      'SUBSCRIPTION_TRANSACTION_MISMATCH',
      'La transacción firmada no corresponde a este cobro.',
    );
  }

  const settledStatus = SETTLED_GATEWAY_STATUS[charge.charge_status];
  const sameTransaction =
    charge.provider_transaction_id === confirmation.providerTransactionId;
  if (
    sameTransaction &&
    settledStatus !== undefined &&
    settledStatus !== confirmation.status
  ) {
    throw new AppError(
      409,
      'SUBSCRIPTION_TRANSACTION_STATE_MISMATCH',
      'La transacción ya está resuelta con otro estado.',
    );
  }
}

/**
 * The provider signs `x_ref_payco`, `x_transaction_id`, the amount and the
 * currency, but **not** our invoice (`x_id_invoice`) nor the status
 * (`x_response`). The only verifiable backing for "this invoice was paid" is
 * therefore that the signed transaction belongs to this charge and to no other:
 * replaying a real approval onto a different reference — where the amount and
 * currency also match — must be refused instead of applying it.
 */
async function assertTransactionNotReplayed(
  tx: Prisma.TransactionClient,
  charge: WebhookRow,
  confirmation: GatewayConfirmation,
): Promise<void> {
  const appliedElsewhere = await tx.subscriptionCharge.findFirst({
    where: {
      providerTransactionId: confirmation.providerTransactionId,
      NOT: { id: charge.charge_id },
    },
    select: { id: true },
  });
  if (appliedElsewhere) {
    throw new AppError(
      409,
      'SUBSCRIPTION_TRANSACTION_REPLAYED',
      'La transacción firmada ya está aplicada a otro cobro.',
    );
  }
}

/** Charge of the reference with its row locked, or 404. */
async function lockCharge(
  tx: Prisma.TransactionClient,
  reference: string,
): Promise<WebhookRow> {
  const rows = await tx.$queryRaw<WebhookRow[]>`
    SELECT
      c.id AS charge_id,
      c.subscription_id,
      c.period_id,
      c.quote_id,
      c.status AS charge_status,
      c.provider_transaction_id,
      c.provider_ref AS charge_provider_ref,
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
      p.plan_id AS period_plan_id,
      q.to_plan_id
    FROM "subscription_charges" c
    JOIN "subscriptions" s ON s.id = c.subscription_id
    LEFT JOIN "subscription_periods" p ON p.id = c.period_id
    LEFT JOIN "subscription_quotes" q ON q.id = c.quote_id
    WHERE c.reference = ${reference}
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

  return charge;
}

/** Approved charge: paid, active and on the plan the payment bought. */
function paidResult(reference: string, planId: string): SubscriptionConfirmationResult {
  return {
    reference,
    chargeStatus: SubscriptionChargeStatus.paid,
    subscriptionStatus: SubscriptionStatus.active,
    appliedPlanId: requirePlan(planId).id,
    alreadyProcessed: false,
  };
}

/**
 * A charge left `pending` by an earlier webhook is still open: the same
 * transaction arriving later as `Aceptada` (or as a rejection) resolves it
 * instead of being acknowledged as already processed. A different transaction
 * id keeps the `SUBSCRIPTION_REFERENCE_REUSED` path.
 */
function resolvesPendingCharge(
  charge: WebhookRow,
  confirmation: GatewayConfirmation,
): boolean {
  return (
    charge.charge_status === SubscriptionChargeStatus.pending &&
    confirmation.status !== 'pending' &&
    charge.provider_transaction_id === confirmation.providerTransactionId
  );
}

function touchOf(confirmation: GatewayConfirmation): ChargeTouch {
  return {
    providerRef: confirmation.providerRef,
    providerTransactionId: confirmation.providerTransactionId,
    providerStatus: confirmation.rawStatus,
  };
}
