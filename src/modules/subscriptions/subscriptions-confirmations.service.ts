import { addPeriod, renewalGraceEndsAt } from './billing-cycle';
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

    return this.applyVerified(confirmation, now);
  }

  async reconcilePending(charge: {
    reference: string; providerRef: string | null; providerTransactionId: string | null;
    amountMinor: bigint; currency: string;
  }, now: Date) {
    if (!charge.providerRef || !this.gateway.lookupTransaction) return 'unavailable';
    const result = await this.gateway.lookupTransaction(charge.providerRef);
    if (!result) return 'unavailable';
    if (result.reference !== charge.reference || result.providerRef !== charge.providerRef ||
      (charge.providerTransactionId !== null && result.providerTransactionId !== charge.providerTransactionId) ||
      result.amountMinor !== charge.amountMinor || result.currency !== charge.currency ||
      result.test !== requireGateway(this.config).testMode) return 'mismatch';
    if (!canApplyLookup(charge.providerTransactionId,result)) return 'pending';
    const outcome = await this.applyVerified(result, now);
    return outcome.chargeStatus === SubscriptionChargeStatus.paid_unmatched ? 'mismatch' : 'processed';
  }

  private applyVerified(confirmation: GatewayConfirmation, now: Date): Promise<SubscriptionConfirmationResult> {
    return this.prisma.$transaction(async (tx) => {
      assertGatewayReference(confirmation.reference);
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
      confirmation.amountMinor === charge.amount_minor &&
      confirmation.currency === charge.currency;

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
      return reconcilePayment(
        tx,
        charge,
        confirmation,
        now,
        touch,
        'amount_mismatch',
        this.logger,
      );
    }

    if (charge.period_id && charge.period_starts_at && charge.period_ends_at) {
      const outcome = await approvePaidPeriod(tx, charge, now, touch);
      if (outcome.reason !== null) {
        return reconcilePayment(
          tx,
          charge,
          confirmation,
          now,
          touch,
          outcome.reason,
          this.logger,
        );
      }
      return paidResult(confirmation.reference, outcome.planId);
    }

    if (charge.quote_id && charge.to_plan_id) {
      // La cotización vale para el ciclo que la sede está pagando: el contrato
      // se relee bajo el bloqueo porque, mientras el webhook esperaba, la sede
      // pudo renovar a otro ciclo, vencer o dejar de estar activa. Aplicar el
      // importe prorrateado a cualquiera de esos estados le daría un contrato
      // que ya no tiene.
      const locked = await lockSubscription(tx, charge.subscription_id);
      const reason = upgradeCycleRejection(charge, locked, now);
      if (reason !== null) {
        return reconcilePayment(
          tx,
          charge,
          confirmation,
          now,
          touch,
          reason,
          this.logger,
        );
      }
      await applyPaidQuote(tx, charge, now, touch, locked);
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
      data: { ...touchOf(confirmation), status: rejected, updatedAt: now },
    });

    // A rejected *upgrade* is not a payment failure of the subscription: the
    // venue keeps the plan it is paying for, and the change it had scheduled
    // for its own cycle end is not the upgrade's to cancel.
    if (charge.quote_id) {
      return this.rejectUpgrade(tx, charge, confirmation, rejected);
    }

    // A rejection must be decided on the rows that exist *now*: the recontract
    // may have closed this period (`skipped`) or another attempt may have
    // settled it (`paid`) while the webhook waited. Those are re-read with the
    // subscription and its period locked, in that order, so nothing here
    // overwrites the contract that replaced this one.
    const locked = await lockRejectionTarget(tx, charge);
    if (rejectionIsSuperseded(charge, locked)) {
      return this.rejectSupersededPeriod(tx, charge, confirmation, rejected);
    }

    if (charge.period_id) {
      await tx.subscriptionPeriod.update({
        where: { id: charge.period_id },
        data: { status: SubscriptionPeriodStatus.failed },
      });
    }

    if (locked?.subscription_status === SubscriptionStatus.active &&
        locked.current_period_end && charge.period_starts_at &&
        locked.current_period_end.getTime() === charge.period_starts_at.getTime() &&
        now >= locked.current_period_end && now < renewalGraceEndsAt(locked.current_period_end)) {
      await tx.subscription.update({
        where: { id: charge.subscription_id }, data: { lastFailureAt: now },
      });
      return {
        reference: confirmation.reference,
        chargeStatus: rejected,
        subscriptionStatus: SubscriptionStatus.active,
        appliedPlanId: effectivePlanId(SubscriptionStatus.active, charge.plan_id),
        alreadyProcessed: false,
      };
    }

    const pausedStatus =
      charge.subscription_status === SubscriptionStatus.expired
        ? SubscriptionStatus.expired
        : SubscriptionStatus.paused;

    if (pausedStatus === SubscriptionStatus.paused) {
      await pauseContract(tx, charge, locked, confirmation, now);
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
 * plan's price), and when even that fails nothing is guessed: the payment goes
 * to reconciliation instead of promoting the venue to whatever it holds today.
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

/**
 * Estado del contrato releído con su fila bloqueada. Es la única fuente para
 * decidir un ascenso: la lectura del cobro (`lockCharge`) es anterior al
 * bloqueo y una renovación, un vencimiento o un alta pueden haberla dejado
 * vieja mientras el webhook esperaba.
 */
interface LockedSubscription {
  subscription_status: SubscriptionStatus;
  current_period_start: Date | null;
  current_period_end: Date | null;
  pending_plan_id: string | null;
  pending_plan_effective_at: Date | null;
  /// Sello de la recontratación en vuelo (`subscriptions.recontract_claimed_at`).
  recontract_claimed_at: Date | null;
}

/** Estado del período y del contrato, releídos con la fila bloqueada. */
interface LockedPeriod extends LockedSubscription {
  period_status: SubscriptionPeriodStatus;
}

/** Cambio de plan agendado que la confirmación puede consumir. */
interface PendingChange {
  pending_plan_id: string | null;
  pending_plan_effective_at: Date | null;
}

/**
 * Locks the subscription row. Every confirmation takes the contract first and
 * its period afterwards, the same order as the recontract
 * (`createReopenedContract` claims the subscription and only then closes its
 * periods): the reverse order would deadlock a webhook against a contract start.
 */
async function lockSubscription(
  tx: Prisma.TransactionClient,
  subscriptionId: string,
): Promise<LockedSubscription | null> {
  const rows = await tx.$queryRaw<LockedSubscription[]>`
    SELECT
      s.status AS subscription_status,
      s.current_period_start,
      s.current_period_end,
      s.pending_plan_id,
      s.pending_plan_effective_at,
      s.recontract_claimed_at
    FROM "subscriptions" s
    WHERE s.id = ${subscriptionId}::uuid
    FOR UPDATE
  `;

  return rows[0] ?? null;
}

/**
 * Locks the period and its subscription — subscription first, then period —
 * before deciding anything about them, and returns both states as they are
 * when the payment is written.
 *
 * The recontract marks the periods of the superseded contract `skipped` inside
 * its own transaction, and the confirmation is the other writer of those rows:
 * without a shared lock both read the same `pending` period, one writes `paid`
 * and the other `skipped`, and whichever commits last wins. With `FOR UPDATE`
 * the two serialize, and the re-read state is what the decision uses.
 */
async function lockPayablePeriod(
  tx: Prisma.TransactionClient,
  subscriptionId: string,
  periodId: string,
): Promise<LockedPeriod | null> {
  const subscription = await lockSubscription(tx, subscriptionId);
  const rows = await tx.$queryRaw<{ period_status: SubscriptionPeriodStatus }[]>`
    SELECT p.status AS period_status
    FROM "subscription_periods" p
    WHERE p.id = ${periodId}::uuid
      AND p."subscription_id" = ${subscriptionId}::uuid
    FOR UPDATE
  `;

  const period = rows[0];
  if (subscription === null || period === undefined) return null;
  return { ...subscription, period_status: period.period_status };
}

/** Bloqueo del período que va a cerrar un rechazo (`null` si el cobro no tiene). */
async function lockRejectionTarget(
  tx: Prisma.TransactionClient,
  charge: WebhookRow,
): Promise<LockedPeriod | null> {
  if (charge.period_id === null) return null;
  return lockPayablePeriod(tx, charge.subscription_id, charge.period_id);
}

/** Los campos del cambio agendado: la fila bloqueada manda sobre la lectura previa. */
function pendingChange(
  charge: WebhookRow,
  locked: LockedSubscription | null,
): PendingChange {
  if (locked === null) {
    return {
      pending_plan_id: charge.pending_plan_id,
      pending_plan_effective_at: charge.pending_plan_effective_at,
    };
  }
  return {
    pending_plan_id: locked.pending_plan_id,
    pending_plan_effective_at: locked.pending_plan_effective_at,
  };
}

/** Cambio agendado que ya estaba vencido al empezar el ciclo: se consume. */
function consumesPendingChange(
  pending: PendingChange,
  cycleStart: Date,
): boolean {
  return (
    pending.pending_plan_id !== null &&
    pending.pending_plan_effective_at !== null &&
    pending.pending_plan_effective_at.getTime() <= cycleStart.getTime()
  );
}

/**
 * Un período pagado consume el cambio agendado solo si es suyo: el plan que
 * quedó pendiente es el que el período compró y su fecha ya venció al empezar.
 */
function consumesPendingPlan(
  pending: PendingChange,
  startsAt: Date,
  planId: string,
): boolean {
  return (
    consumesPendingChange(pending, startsAt) && planId === pending.pending_plan_id
  );
}

/**
 * Why a pro-rated upgrade must not be applied, or `null` when it can.
 *
 * The contract is the one re-read under the lock: while the webhook waited the
 * venue may have renewed into another cycle, expired or been paused. An expired
 * row keeps the dates of its last cycle, so matching the quote proves nothing
 * about a contract the venue is still paying for — reviving it would hand out a
 * cycle nobody paid. A cycle that has already ended is discarded even when its
 * dates still coincide with the quote's.
 */
function upgradeCycleRejection(
  charge: WebhookRow,
  locked: LockedSubscription | null,
  now: Date,
): string | null {
  const status =
    locked === null ? charge.subscription_status : locked.subscription_status;
  const cycleStart =
    locked === null ? charge.current_period_start : locked.current_period_start;
  const cycleEnd =
    locked === null ? charge.current_period_end : locked.current_period_end;

  if (status !== SubscriptionStatus.active) return 'subscription_not_active';
  if (cycleStart === null || cycleEnd === null) return 'quote_cycle_moved';
  if (cycleEnd.getTime() <= now.getTime()) return 'cycle_already_ended';
  if (charge.quote_period_start === null || charge.quote_period_end === null) {
    return null;
  }
  if (cycleStart.getTime() !== charge.quote_period_start.getTime()) {
    return 'quote_cycle_moved';
  }
  if (cycleEnd.getTime() !== charge.quote_period_end.getTime()) {
    return 'quote_cycle_moved';
  }
  return null;
}

/**
 * A period that cannot be applied any more: the recontract of the venue closed
 * it (`skipped`) or another attempt already settled it (`paid`). Both are
 * terminal and neither is overwritten.
 */
function periodNotApplicable(locked: LockedPeriod): boolean {
  return (
    locked.period_status === SubscriptionPeriodStatus.skipped ||
    locked.period_status === SubscriptionPeriodStatus.paid
  );
}

/**
 * The rejection closes an attempt over a period the venue no longer owes: the
 * recontract skipped it, another payment settled it, or the period belongs to
 * the contract the venue replaced. Pausing would take down the contract that
 * replaced it, and writing `failed` would put the superseded cycle back in the
 * payable queue.
 */
function rejectionIsSuperseded(
  charge: WebhookRow,
  locked: LockedPeriod | null,
): boolean {
  const status = locked === null ? charge.period_status : locked.period_status;
  if (status === SubscriptionPeriodStatus.skipped) return true;
  if (status === SubscriptionPeriodStatus.paid) return true;
  return locked !== null && belongsToSupersededContract(charge, locked);
}

/**
 * Pausa el contrato y la audita en la misma transacción. El sello de
 * recontratación solo se borra cuando es el de este intento: una reclamación
 * posterior al período rechazado pertenece a un alta en vuelo y borrarla
 * dejaría a la sede sin sello con el contrato a medias.
 */
async function pauseContract(
  tx: Prisma.TransactionClient,
  charge: WebhookRow,
  locked: LockedPeriod | null,
  confirmation: GatewayConfirmation,
  now: Date,
): Promise<void> {
  await tx.subscription.update({
    where: { id: charge.subscription_id },
    data: {
      status: SubscriptionStatus.paused,
      pausedAt: charge.paused_at ?? now,
      lastFailureAt: now,
      ...claimRelease(charge, locked),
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

/**
 * The recontract mark that a rejected attempt does close: its own. A mark
 * stamped after the rejected period started belongs to a contract start that is
 * still in flight, and pausing must not leave that start without its claim —
 * two starts would then reopen the same row.
 */
function claimRelease(
  charge: WebhookRow,
  locked: LockedPeriod | null,
): { recontractClaimedAt?: null } {
  const claimedAt = locked === null ? null : locked.recontract_claimed_at;
  if (!(claimedAt instanceof Date)) return { recontractClaimedAt: null };
  if (charge.period_starts_at === null) return { recontractClaimedAt: null };
  if (claimedAt.getTime() > charge.period_starts_at.getTime()) return {};
  return { recontractClaimedAt: null };
}

/**
 * The period belongs to the contract the venue replaced: it started before the
 * recontract claimed the row and the venue is paying the new one. Applying it
 * would move the subscription back to a cycle the new contract superseded.
 */
function belongsToSupersededContract(
  charge: WebhookRow,
  locked: LockedPeriod,
): boolean {
  const claimedAt = locked.recontract_claimed_at;
  if (!(claimedAt instanceof Date)) return false;
  if (locked.subscription_status !== SubscriptionStatus.pending_payment) return false;
  if (charge.period_starts_at === null) return false;
  return charge.period_starts_at.getTime() < claimedAt.getTime();
}

/** Resultado de aprobar un período: aplicado, o el motivo de la conciliación. */
type PeriodApproval =
  | { reason: null; planId: string }
  | { reason: string; planId: null };

/**
 * Approved period, or the reason it must not be applied.
 *
 * The period is re-read with its row locked, so the decision is taken against
 * the state that exists when the payment is written and not against the
 * snapshot read before the lock. A period that is superseded, already settled,
 * of a contract the venue replaced, or whose plan cannot be resolved leaves the
 * subscription and the venue's plan untouched and goes to reconciliation: the
 * money is real, the contract it would buy is not.
 */
export async function approvePaidPeriod(
  tx: Prisma.TransactionClient,
  charge: WebhookRow,
  now: Date,
  touch: ChargeTouch | { providerStatus: 'verified_transfer' },
): Promise<PeriodApproval> {
  const locked = await lockPayablePeriod(
    tx,
    charge.subscription_id,
    charge.period_id!,
  );

  if (locked === null || periodNotApplicable(locked)) {
    return { reason: 'period_superseded', planId: null };
  }
  if (belongsToSupersededContract(charge, locked)) {
    return { reason: 'contract_superseded', planId: null };
  }

  const resolvedPlanId = resolvePeriodPlan(charge);
  if (resolvedPlanId === null) {
    // Un período histórico cuyo plan no se puede resolver no activa nada: se
    // cierra el período (el dinero llegó y no se vuelve a cobrar) y se deja el
    // evento para que soporte decida el plan o la devolución.
    await closeUnresolvedPeriod(tx, charge, now);
    return { reason: 'period_plan_unresolved', planId: null };
  }

  const expired = now >= charge.period_ends_at!;
  const startsAt = expired ? now : charge.period_starts_at!;
  const endsAt = expired ? addPeriod(now, charge.periodicity as Periodicity) : charge.period_ends_at!;
  await tx.subscriptionPeriod.update({
    where: { id: charge.period_id! },
    data: { status: SubscriptionPeriodStatus.paid, paidAt: now,
      ...(expired ? { startsAt, endsAt } : {}),
    },
  });
  await tx.subscriptionCharge.update({
    where: { id: charge.charge_id },
    data: {
      ...touch,
      status: SubscriptionChargeStatus.paid,
      confirmedAt: now,
    },
  });

  const appliedFree = resolvedPlanId === FREE_PLAN_ID;
  // El cambio agendado se compara con la fila bloqueada: un descenso que la
  // sede programó mientras el webhook esperaba no se borra con la lectura
  // anterior al bloqueo.
  const pendingConsumed = consumesPendingPlan(
    pendingChange(charge, locked),
    charge.period_starts_at!,
    resolvedPlanId,
  );

  await tx.subscription.update({
    where: { id: charge.subscription_id },
    data: {
      planId: resolvedPlanId,
      priceMinor: appliedFree
        ? 0n
        : priceFor(resolvedPlanId, charge.periodicity as Periodicity),
      status: appliedFree ? SubscriptionStatus.expired : SubscriptionStatus.active,
      currentPeriodStart: startsAt,
      currentPeriodEnd: endsAt,
      nextChargeAt: appliedFree ? null : endsAt,
      pausedAt: null,
      // El período pagado consume la reclamación de recontratación: ya hay
      // contrato y su período.
      recontractClaimedAt: null,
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
        planId: resolvedPlanId,
        ...(expired ? {
          originalStart: charge.period_starts_at!.toISOString(),
          originalEnd: charge.period_ends_at!.toISOString(),
          newStart: startsAt.toISOString(), newEnd: endsAt.toISOString(),
        } : {}),
        amountMinor: charge.amount_minor.toString(),
      },
    },
  });

  await syncEstablishmentPlan(tx, charge.establishment_id, resolvedPlanId);

  return { reason: null, planId: resolvedPlanId };
}

/**
 * Closes a period whose plan cannot be resolved without moving the contract:
 * the period is `paid` (the money arrived and the venue must not be charged for
 * it again) and the event leaves the decision to support. The subscription, its
 * cycle and `establishments.plan_id` are untouched.
 */
async function closeUnresolvedPeriod(
  tx: Prisma.TransactionClient,
  charge: WebhookRow,
  now: Date,
): Promise<void> {
  await tx.subscriptionPeriod.update({
    where: { id: charge.period_id! },
    data: { status: SubscriptionPeriodStatus.paid, paidAt: now },
  });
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
}

/**
 * Money the provider approved that must not move the plan: the charge is kept
 * as `paid_unmatched` (with its transaction) plus an event, so support can
 * refund or reconcile it. Silence would lose the payment; applying it would
 * grant a contract the venue did not pay for.
 */
async function reconcilePayment(
  tx: Prisma.TransactionClient,
  charge: WebhookRow,
  confirmation: GatewayConfirmation,
  now: Date,
  touch: ChargeTouch,
  reason: string,
  logger: AppLogger,
): Promise<SubscriptionConfirmationResult> {
  await tx.subscriptionCharge.update({
    where: { id: charge.charge_id },
    data: {
      ...touch,
      status: SubscriptionChargeStatus.paid_unmatched,
      confirmedAt: now,
    },
  });
  logger.raw.warn(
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
    appliedPlanId: effectivePlanId(charge.subscription_status, charge.plan_id),
    alreadyProcessed: false,
  };
}

/** Approved upgrade: the quote is confirmed and the plan applies now. */
async function applyPaidQuote(
  tx: Prisma.TransactionClient,
  charge: WebhookRow,
  now: Date,
  touch: ChargeTouch,
  locked: LockedSubscription | null,
): Promise<void> {
  const toPlanId = charge.to_plan_id!;
  const cycleStart = locked?.current_period_start ?? charge.current_period_start!;
  // La cotización se pagó para el ciclo vigente: el siguiente cobro sigue
  // siendo el fin de ese ciclo, no el instante de la confirmación.
  const cycleEnd =
    (locked === null ? charge.current_period_end : locked.current_period_end) ??
    now;
  // Un descenso programado *después* de cotizar sigue siendo la decisión de la
  // sede para el fin de su ciclo: el ascenso se paga para lo que queda de éste
  // y no puede borrar la baja ni la no renovación que se agendó para el
  // siguiente. Solo se consume el cambio que ya estaba vencido al empezar el
  // ciclo (una fila heredada, no un descenso futuro), y se compara con la
  // lectura bloqueada para no borrar el que se agendó mientras el webhook
  // esperaba.
  const pendingConsumed = consumesPendingChange(
    pendingChange(charge, locked),
    cycleStart,
  );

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
      nextChargeAt: cycleEnd,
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

// Sin un aviso previo solo vinculamos una aprobación confirmada por el proveedor.
function canApplyLookup(previousId:string|null, result:GatewayConfirmation) {
  if (!result.providerTransactionId || result.status==='pending') return false;
  return previousId!==null || result.status==='approved';
}

function assertGatewayReference(reference: string) {
  if (reference.startsWith('bank_')) {
    throw new AppError(409,'EXTERNAL_TRANSFER','Referencia ajena a la pasarela.');
  }
}

/** Charge of the reference with its row locked, or 404. */
export async function lockCharge(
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
