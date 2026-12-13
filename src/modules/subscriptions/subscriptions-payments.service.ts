import { randomUUID } from 'node:crypto';
import {
  SubscriptionChargeStatus,
  SubscriptionPeriodStatus,
  SubscriptionStatus,
  type BillingPeriodicity,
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
type CheckoutSession = {
  sessionId: string;
  checkoutScriptUrl: string;
  testMode: boolean;
};
/** Commercial terms of the contract a start is opening. */
type ContractTerms = {
  planId: string;
  periodicity: Periodicity;
  priceMinor: bigint;
  periodEnd: Date;
};
/**
 * Every field the claim overwrites on an expired subscription, kept to give
 * the row back exactly as it was if the start does not finish.
 */
type ContractSnapshot = {
  planId: string;
  periodicity: BillingPeriodicity;
  priceMinor: bigint;
  currency: string;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  nextChargeAt: Date | null;
  autoRenew: boolean;
  cancelAtPeriodEnd: boolean;
  pendingPlanId: string | null;
  pendingPlanEffectiveAt: Date | null;
  pausedAt: Date | null;
  lastFailureAt: Date | null;
  recontractClaimedAt: Date | null;
};
/**
 * Expired subscription already claimed by this start, before its checkout.
 * `claimedUpdatedAt` is the row's version right after the claim: the release
 * only overwrites a row nobody else touched (a confirmed payment moves the
 * status away from `pending_payment` and any concurrent write moves this).
 *
 * The snapshot of a taken-over claim is the dead claim's row, so it restores
 * the fields that claim overwrote — never the `pending_payment` it left.
 */
type ExpiredClaim = {
  subscriptionId: string;
  snapshot: ContractSnapshot;
  claimedUpdatedAt: Date;
};
/** Data of the contract a start is opening (first one or a re-contract). */
type ContractOpeningInput = ContractTerms & {
  actorId: string;
  now: Date;
  reference: string;
  checkoutSessionId: string;
};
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
   * instead of answering `SUBSCRIPTION_ALREADY_EXISTS` forever. The row is
   * claimed *before* the checkout session is opened — a conditional update on
   * `expired` — so two simultaneous starts cannot both reach the gateway and
   * leave two sessions for one contract.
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

    const periodEnd = addPeriod(now, input.periodicity);
    const opening = {
      planId: plan.id,
      periodicity: input.periodicity,
      priceMinor,
      periodEnd,
    };
    const claim = await claimExpiredContract(
      this.prisma,
      establishmentId,
      opening,
      now,
    );
    const reference = `sub_${randomUUID()}`;
    const session = await this.openContractCheckout(claim, {
      reference,
      priceMinor,
      description: `Plan ${plan.name} · ${input.periodicity}`,
    });

    let created: { subscriptionId: string; charge: { id: string; reference: string } };
    try {
      created =
        claim === null
          ? await this.createFirstContract(establishmentId, {
              ...opening,
              actorId,
              now,
              reference,
              checkoutSessionId: session.sessionId,
            })
          : await this.createReopenedContract(claim.subscriptionId, {
              ...opening,
              actorId,
              now,
              reference,
              checkoutSessionId: session.sessionId,
            });
    } catch (error) {
      // The transaction rolled back: the claimed row has no period, so give it
      // back before surfacing the original error. A failure after the commit
      // (formatting the view) is not compensated.
      if (claim !== null) {
        await releaseExpiredClaim(this.prisma, claim);
      }
      if (isUniqueViolation(error)) {
        throw new AppError(
          409,
          'SUBSCRIPTION_ALREADY_EXISTS',
          'La sede ya tiene una suscripción.',
        );
      }
      throw error;
    }

    return checkoutView(
      created.subscriptionId,
      created.charge,
      session,
      priceMinor,
      DEFAULT_CURRENCY,
    );
  }

  /**
   * Opens the session of a start, giving the claimed row back if the gateway
   * cannot answer: an expired subscription left claimed without a period could
   * neither pay nor contract again.
   */
  private async openContractCheckout(
    claim: ExpiredClaim | null,
    input: { reference: string; priceMinor: bigint; description: string },
  ): Promise<CheckoutSession> {
    try {
      return await openCheckout(
        this.gateway,
        this.config,
        input.reference,
        input.priceMinor,
        DEFAULT_CURRENCY,
        input.description,
      );
    } catch (error) {
      if (claim !== null) {
        await releaseExpiredClaim(this.prisma, claim);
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
    assertPeriodOfCurrentContract(subscription, period);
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

    // Intento pendiente sin sesión: o lo tiene la pasada diaria (reserva en
    // vuelo) o es un reclamo abandonado. Abrir otro checkout aquí competiría
    // con esa reserva y podría duplicar el cobro del período; se responde un
    // 409 recuperable para que el socio reintente en unos minutos.
    if (
      latest?.status === SubscriptionChargeStatus.pending &&
      !latest.checkoutSessionId
    ) {
      throw new AppError(
        409,
        'SUBSCRIPTION_PAYMENT_IN_PROGRESS',
        'Hay un intento de pago en curso para este período. Reintenta en unos minutos.',
      );
    }

    return this.openNextAttempt(subscription, period, latest, actorId, now, gatewayConfig);
  }

  /**
   * First contract: subscription, first period, first charge and the
   * `subscription_started` event in one transaction. Without the charge the
   * session would be untraceable and the webhook would 404; without the event
   * the contract would exist with no audit trail. The gateway call already
   * happened outside, so a rollback only leaves an unused session.
   */
  private async createFirstContract(
    establishmentId: string,
    input: ContractOpeningInput,
  ): Promise<{ subscriptionId: string; charge: { id: string; reference: string } }> {
    return this.prisma.$transaction(async (tx) => {
      const subscription = await tx.subscription.create({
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
      });

      const charge = await createPeriodAndCharge(tx, subscription.id, input);
      await logStartedEvent(tx, subscription.id, input, charge);

      return { subscriptionId: subscription.id, charge };
    });
  }

  /**
   * Re-contract: the expired row was already reopened by the claim, so this
   * only closes the periods the old contract left open and opens the new one —
   * in a single transaction with its event, so the venue never owes both
   * contracts and never starts one without an audit entry.
   */
  private async createReopenedContract(
    subscriptionId: string,
    input: ContractOpeningInput,
  ): Promise<{ subscriptionId: string; charge: { id: string; reference: string } }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.subscriptionPeriod.updateMany({
        where: {
          subscriptionId,
          status: {
            in: [SubscriptionPeriodStatus.pending, SubscriptionPeriodStatus.failed],
          },
        },
        data: { status: SubscriptionPeriodStatus.skipped },
      });

      const charge = await createPeriodAndCharge(tx, subscriptionId, input);
      await logStartedEvent(tx, subscriptionId, input, charge);

      return { subscriptionId, charge };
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
   * Next attempt on the same period. The gateway session is opened first
   * (outside any transaction); the charge row and its `payment_session_created`
   * event are then written in one transaction, so an audited session cannot
   * exist without its charge or the other way round.
   *
   * `(period, attempt)` is unique, so a concurrent request that wins the insert
   * hands its session to this one.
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
      const charge = await this.prisma.$transaction(async (tx) => {
        const created = await tx.subscriptionCharge.create({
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
          tx,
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

        return created;
      });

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

/**
 * `subscription_started` inside the contract transaction: the event is part of
 * the contract's own write, so a failure rolls the venue's subscription back
 * instead of leaving a start nobody can trace.
 */
async function logStartedEvent(
  tx: Prisma.TransactionClient,
  subscriptionId: string,
  input: ContractOpeningInput,
  charge: { reference: string },
): Promise<void> {
  await logSubscriptionEvent(tx, subscriptionId, 'subscription_started', input.actorId, {
    planId: input.planId,
    periodicity: input.periodicity,
    reference: charge.reference,
  });
}

/**
 * Period and its first charge, inside the caller's transaction. The period
 * stores the plan it was priced for, so the webhook applies what was bought.
 */
async function createPeriodAndCharge(
  tx: Prisma.TransactionClient,
  subscriptionId: string,
  input: ContractOpeningInput,
): Promise<{ id: string; reference: string }> {
  const period = await tx.subscriptionPeriod.create({
    data: {
      subscriptionId,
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

  return tx.subscriptionCharge.create({
    data: {
      subscriptionId,
      periodId: period.id,
      attempt: 1,
      reference: input.reference,
      amountMinor: input.priceMinor,
      currency: DEFAULT_CURRENCY,
      checkoutSessionId: input.checkoutSessionId,
    },
    select: { id: true, reference: true },
  });
}

/**
 * Margen durante el cual una reclamación sin período pertenece a la petición
 * que la tomó. El arranque hace una sola llamada al proveedor (10 s de
 * `REQUEST_TIMEOUT_MS`) más escrituras locales, así que pasado este margen la
 * reclamación es de un proceso que murió y otra petición puede retomarla.
 */
export const RECONTRACT_CLAIM_LEASE_MS = 2 * 60 * 1000;

/** Columns of an expired contract needed to claim it and to give it back. */
const EXPIRED_CONTRACT_SELECT = {
  id: true,
  status: true,
  planId: true,
  periodicity: true,
  priceMinor: true,
  currency: true,
  currentPeriodStart: true,
  currentPeriodEnd: true,
  autoRenew: true,
  nextChargeAt: true,
  cancelAtPeriodEnd: true,
  pendingPlanId: true,
  pendingPlanEffectiveAt: true,
  pausedAt: true,
  lastFailureAt: true,
  recontractClaimedAt: true,
  updatedAt: true,
} satisfies Prisma.SubscriptionSelect;

type ExpiredContractRow = Prisma.SubscriptionGetPayload<{
  select: typeof EXPIRED_CONTRACT_SELECT;
}>;

/** Snapshot of every field the claim overwrites. */
function contractSnapshot(row: ExpiredContractRow): ContractSnapshot {
  return {
    planId: row.planId,
    periodicity: row.periodicity,
    priceMinor: row.priceMinor,
    currency: row.currency,
    currentPeriodStart: row.currentPeriodStart,
    currentPeriodEnd: row.currentPeriodEnd,
    nextChargeAt: row.nextChargeAt,
    autoRenew: row.autoRenew,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    pendingPlanId: row.pendingPlanId,
    pendingPlanEffectiveAt: row.pendingPlanEffectiveAt,
    pausedAt: row.pausedAt,
    lastFailureAt: row.lastFailureAt,
    recontractClaimedAt: row.recontractClaimedAt,
  };
}

/**
 * State the claim writes on the row. `recontractClaimedAt` is the claim's own
 * mark: with it a start knows whether what it finds is its own claim, the
 * claim of a live request or the one a dead process left behind.
 */
function contractClaimData(
  opening: ContractTerms,
  now: Date,
): Prisma.SubscriptionUpdateManyMutationInput {
  return {
    planId: opening.planId,
    status: SubscriptionStatus.pending_payment,
    periodicity: opening.periodicity,
    priceMinor: opening.priceMinor,
    currency: DEFAULT_CURRENCY,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    nextChargeAt: opening.periodEnd,
    autoRenew: true,
    cancelAtPeriodEnd: false,
    pendingPlanId: null,
    pendingPlanEffectiveAt: null,
    pausedAt: null,
    lastFailureAt: null,
    recontractClaimedAt: now,
  };
}

/**
 * Claims the expired subscription of the venue for a new contract, or answers
 * 409 when there is one that cannot be re-contracted.
 *
 * The claim is a conditional update on `expired`: of two simultaneous starts
 * only one gets a row back, and the loser is refused *before* it can open a
 * second checkout session. Returning `null` means the venue has no subscription
 * yet and the start has to create it.
 *
 * A row left in `pending_payment` by a claim whose process died before
 * writing the period is taken over instead of refused: without that, the venue
 * could neither pay (no period) nor contract again (`SUBSCRIPTION_ALREADY_EXISTS`)
 * and would need manual repair.
 */
async function claimExpiredContract(
  prisma: PrismaService,
  establishmentId: string,
  opening: ContractTerms,
  now: Date,
): Promise<ExpiredClaim | null> {
  const existing = await prisma.subscription.findUnique({
    where: { establishmentId },
    select: EXPIRED_CONTRACT_SELECT,
  });
  if (existing === null) return null;

  if (existing.status === SubscriptionStatus.pending_payment) {
    return claimAbandonedStart(prisma, existing, opening, now);
  }
  if (existing.status !== SubscriptionStatus.expired) {
    throw alreadyContracted();
  }

  const [claimed] = await prisma.subscription.updateManyAndReturn({
    where: { id: existing.id, status: SubscriptionStatus.expired },
    data: contractClaimData(opening, now),
    select: { updatedAt: true },
  });
  if (claimed === undefined) {
    // Another start claimed the row between the read and the update.
    throw alreadyContracted();
  }

  return {
    subscriptionId: existing.id,
    claimedUpdatedAt: claimed.updatedAt,
    snapshot: contractSnapshot(existing),
  };
}

/**
 * Takes over a claim whose process died between the claim and the period.
 *
 * Three things have to hold, and all three are checked against the row and the
 * periods instead of trusting timing alone: the claim is older than the lease
 * (a live request is still inside its gateway call), no period of *this* claim
 * exists (the period is the contract — with one, the venue must pay it, not
 * open a second one), and the conditional update still finds the same version
 * (a concurrent confirmation moves it). The loser of that update is refused.
 */
async function claimAbandonedStart(
  prisma: PrismaService,
  existing: ExpiredContractRow,
  opening: ContractTerms,
  now: Date,
): Promise<ExpiredClaim> {
  const claimedAt = existing.recontractClaimedAt;
  if (
    claimedAt === null ||
    now.getTime() - claimedAt.getTime() < RECONTRACT_CLAIM_LEASE_MS
  ) {
    throw alreadyContracted();
  }

  const live = await prisma.subscriptionPeriod.findFirst({
    where: {
      subscriptionId: existing.id,
      startsAt: { gte: claimedAt },
      status: { in: [SubscriptionPeriodStatus.pending, SubscriptionPeriodStatus.failed] },
    },
    select: { id: true },
  });
  if (live) throw alreadyContracted();

  const [claimed] = await prisma.subscription.updateManyAndReturn({
    where: {
      id: existing.id,
      status: SubscriptionStatus.pending_payment,
      updatedAt: existing.updatedAt,
    },
    data: contractClaimData(opening, now),
    select: { updatedAt: true },
  });
  if (claimed === undefined) throw alreadyContracted();

  return {
    subscriptionId: existing.id,
    claimedUpdatedAt: claimed.updatedAt,
    snapshot: contractSnapshot(existing),
  };
}

/**
 * Gives the claimed row back when the start did not finish: an expired
 * subscription left claimed without a period would neither pay nor contract
 * again. Conditional on the row still being the one this start claimed
 * (`pending_payment` at `claimedUpdatedAt`), so a concurrent change or an
 * already confirmed payment is never overwritten. Best effort — the start's
 * own error is what the caller sees.
 *
 * The claim's own mark is cleared only when the row carried one: a taken-over
 * claim has to lose it, while the expired row of the ordinary path never had
 * it and its restore must stay exactly the snapshot it read.
 */
async function releaseExpiredClaim(
  prisma: PrismaService,
  claim: ExpiredClaim,
): Promise<void> {
  const { recontractClaimedAt, ...snapshot } = claim.snapshot;
  // El sello se borra solo si la fila lo tenía: la reclamación retomada tiene
  // que perderlo, y la fila vencida del camino normal nunca lo llevó, así que
  // su devolución sigue siendo exactamente la instantánea que leyó.
  const hadClaim = recontractClaimedAt instanceof Date;
  try {
    await prisma.subscription.updateMany({
      where: {
        id: claim.subscriptionId,
        status: SubscriptionStatus.pending_payment,
        updatedAt: claim.claimedUpdatedAt,
      },
      data: {
        ...snapshot,
        ...(hadClaim ? { recontractClaimedAt: null } : {}),
        status: SubscriptionStatus.expired,
      },
    });
  } catch {
    // Nothing else to do: support can reopen a row that stayed claimed.
  }
}

/** `POST .../payment-session` never charges a period of a superseded contract. */
function assertPeriodOfCurrentContract(
  subscription: SubscriptionRecord,
  period: PayablePeriod,
): void {
  const claimedAt = subscription.recontractClaimedAt;
  if (subscription.status !== SubscriptionStatus.pending_payment) return;
  if (claimedAt === null) return;
  // Mientras la recontratación está en vuelo el período que sigue en pie es el
  // del contrato anterior: cobrarlo dejaría a la sede pagando dos contratos.
  // El contrato nuevo empieza en el instante reclamado.
  if (period.startsAt.getTime() >= claimedAt.getTime()) return;

  throw new AppError(
    409,
    'SUBSCRIPTION_START_IN_PROGRESS',
    'La sede está abriendo un contrato nuevo: el período anterior ya no se cobra.',
  );
}

function alreadyContracted(): AppError {
  return new AppError(
    409,
    'SUBSCRIPTION_ALREADY_EXISTS',
    'La sede ya tiene una suscripción. Usa la sesión de pago o el cambio de plan.',
  );
}

