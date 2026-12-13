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
import { requireAuthenticGatewayResult } from '@/modules/card-payments/gateway/gateway-confirmation.guard';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  effectivePlanId,
  findPlan,
  FREE_PLAN_ID,
  planForPersistedPrice,
  priceFor,
  requirePlan,
  type Periodicity,
  type PlanId,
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

    // Sandbox transaction in live mode, and the result authenticated with the
    // provider: the signature does not cover the invoice nor the outcome.
    await requireAuthenticGatewayResult(
      this.gateway,
      confirmation,
      gatewayConfig.testMode,
    );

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
      this.logger.raw.warn(
        {
          event: 'subscription_amount_mismatch',
          reference: confirmation.reference,
          expectedMinor: charge.amount_minor.toString(),
          receivedMinor: confirmation.amountMinor?.toString() ?? null,
        },
        'subscription_amount_mismatch',
      );
      return this.markUnmatched(tx, charge, confirmation, now, touch, 'amount_mismatch');
    }

    if (charge.period_id && charge.period_starts_at && charge.period_ends_at) {
      // Un período `skipped` pertenece al contrato que la sede ya reemplazó:
      // el dinero llegó, pero aplicarlo devolvería la sede a un ciclo y a un
      // plan que dejó de estar vigente. Se registra para conciliación.
      if (charge.period_status === SubscriptionPeriodStatus.skipped) {
        return this.markUnmatched(
          tx,
          charge,
          confirmation,
          now,
          touch,
          'period_superseded',
        );
      }
      const appliedPlanId = await applyPaidPeriod(tx, charge, now, touch);
      return paidResult(confirmation.reference, appliedPlanId);
    }

    if (charge.quote_id && charge.to_plan_id) {
      // La cotización vale para el ciclo que la sede está pagando: si ya renovó
      // a otro, el ascenso prorrateado dejó de existir aunque su TTL siga vivo.
      if (quoteCycleMoved(charge)) {
        return this.markUnmatched(
          tx,
          charge,
          confirmation,
          now,
          touch,
          'quote_cycle_moved',
        );
      }
      await applyPaidQuote(tx, charge, now, touch);
      return paidResult(confirmation.reference, charge.to_plan_id);
    }

    throw new AppError(
      409,
      'SUBSCRIPTION_CHARGE_UNLINKED',
      'El cobro no está ligado a un período ni a una cotización.',
    );
  }

  /**
   * Money the provider approved that must not move the plan: the charge is kept
   * as `paid_unmatched` (with its transaction) plus an event, so support can
   * refund or reconcile it. Silence would lose the payment; applying it would
   * grant a contract the venue did not pay for.
   */
  private async markUnmatched(
    tx: Prisma.TransactionClient,
    charge: WebhookRow,
    confirmation: GatewayConfirmation,
    now: Date,
    touch: ChargeTouch,
    reason: string,
  ): Promise<SubscriptionConfirmationResult> {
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
        event: 'subscription_payment_requires_reconciliation',
        reference: confirmation.reference,
        reason,
        subscriptionId: charge.subscription_id,
      },
      'subscription_payment_requires_reconciliation',
    );
    await tx.subscriptionEvent.create({
      data: {
        subscriptionId: charge.subscription_id,
        type: 'payment_requires_reconciliation',
        actorUserId: null,
        metadata: {
          reference: confirmation.reference,
          reason,
          providerStatus: confirmation.rawStatus,
        },
      },
    });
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

    // A rejected *upgrade* is not a payment failure of the subscription: the
    // venue keeps the plan it is paying for, and the change it had scheduled
    // for its own cycle end is not the upgrade's to cancel.
    if (charge.quote_id) {
      return this.rejectUpgrade(tx, charge, confirmation, rejected);
    }

    // A period the venue no longer owes (superseded by a new contract) cannot
    // pause the contract that replaced it: the rejection only closes the old
    // attempt, it does not touch the subscription nor the establishment plan.
    if (charge.period_status === SubscriptionPeriodStatus.skipped) {
      return this.rejectSupersededPeriod(tx, charge, confirmation, rejected);
    }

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
   * Rejection of a charge whose period the venue no longer owes: the attempt is
   * closed and nothing else moves. Pausing here would take down the contract
   * the venue re-contracted, and flipping the period to `failed` would put the
   * superseded cycle back in the payable queue.
   */
  private async rejectSupersededPeriod(
    tx: Prisma.TransactionClient,
    charge: WebhookRow,
    confirmation: GatewayConfirmation,
    rejected: SubscriptionChargeStatus,
  ): Promise<SubscriptionConfirmationResult> {
    await tx.subscriptionEvent.create({
      data: {
        subscriptionId: charge.subscription_id,
        type: 'payment_rejected_superseded',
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
   * Rejected upgrade: the charge and the quote die and the subscription keeps
   * the plan it already pays for.
   *
   * Nothing is written on the subscription: an upgrade that was never paid
   * cannot undo the downgrade the venue scheduled for the end of *its* cycle.
   * Downgrading the venue here would punish it for a failed upgrade it never
   * had.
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

}

/**
 * Plan that the paid period was priced for, or `null` when there is no
 * evidence. The column is authoritative; for periods created before it existed
 * the persisted amount still identifies the plan (it was computed from that
 * plan's price), and when even that fails nothing is guessed — the subscription
 * keeps what it has instead of being promoted to whatever it holds today.
 */
function resolvePeriodPlan(charge: WebhookRow): PlanId | null {
  if (charge.period_plan_id !== null) {
    const stored = findPlan(charge.period_plan_id);
    // Un plan que ya no está en el catálogo no puede aplicarse: se resuelve por
    // el importe, y si tampoco coincide, por la vía sin evidencia.
    if (stored) return stored.id;
  }
  return planForPersistedPrice(charge.amount_minor, charge.periodicity as Periodicity);
}

/** The quote was priced for an earlier cycle than the one now being paid. */
function quoteCycleMoved(charge: WebhookRow): boolean {
  if (charge.quote_period_start === null || charge.quote_period_end === null) {
    return false;
  }
  if (charge.current_period_start === null || charge.current_period_end === null) {
    return false;
  }
  return (
    charge.current_period_start.getTime() !== charge.quote_period_start.getTime() ||
    charge.current_period_end.getTime() !== charge.quote_period_end.getTime()
  );
}

/**
 * Approved period: the period is paid, the subscription moves to the plan of
 * that period (a scheduled change applies if it was due) and the venue's plan
 * follows in the same transaction.
 */
async function applyPaidPeriod(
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
  const resolvedPlanId = resolvePeriodPlan(charge);
  const appliedPlanId = resolvedPlanId ?? charge.plan_id;
  const appliedFree = resolvedPlanId === FREE_PLAN_ID;
  const pendingConsumed =
    charge.pending_plan_id !== null &&
    charge.pending_plan_effective_at !== null &&
    charge.pending_plan_effective_at.getTime() <= startsAt.getTime() &&
    appliedPlanId === charge.pending_plan_id;

  await tx.subscription.update({
    where: { id: charge.subscription_id },
    data: {
      // Without evidence the plan is left untouched: a Básico period of a venue
      // that has since upgraded to Premium must not be read as Premium.
      ...(resolvedPlanId === null
        ? {}
        : {
            planId: appliedPlanId,
            priceMinor: appliedFree
              ? 0n
              : priceFor(appliedPlanId, charge.periodicity as Periodicity),
          }),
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

  if (resolvedPlanId === null) {
    await tx.subscriptionEvent.create({
      data: {
        subscriptionId: charge.subscription_id,
        type: 'period_plan_unresolved',
        actorUserId: null,
        metadata: {
          reference: charge.reference,
          periodId: charge.period_id,
          amountMinor: charge.amount_minor.toString(),
        },
      },
    });
    return appliedPlanId;
  }

  await syncEstablishmentPlan(tx, charge.establishment_id, appliedPlanId);

  return appliedPlanId;
}

/** Approved upgrade: the quote is confirmed and the plan applies now. */
async function applyPaidQuote(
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
      s.current_period_start,
      s.current_period_end,
      s.paused_at,
      p.starts_at AS period_starts_at,
      p.ends_at AS period_ends_at,
      p.plan_id AS period_plan_id,
      p.status AS period_status,
      q.to_plan_id,
      q.period_start AS quote_period_start,
      q.period_end AS quote_period_end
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
