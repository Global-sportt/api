import { SubscriptionPeriodStatus, SubscriptionStatus, type Prisma } from '@prisma/client';
import { AppLogger } from '@/common/logging/app-logger.service';
import { AppConfigService } from '@/config/app-config.service';
import type { PaymentGateway } from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
import { addPeriod } from './billing-cycle';
import { FREE_PLAN_ID, priceFor, type Periodicity } from './plan-catalog';
import {
  DRY_RUN_PERIOD_ID,
  acceptsAutomaticCharge,
  loadDailyReservation,
  openDailyChargeAttempt,
  reasonOf,
  systemClock,
  type ChargeClock,
} from './subscriptions-daily-attempt';
import {
  isUniqueViolation,
  logSubscriptionEvent,
  syncEstablishmentPlan,
} from './subscriptions.support';
import type { DailyBillingOptions, DailyBillingSummary } from './subscriptions.types';

const DUE_SELECT = {
  id: true,
  establishmentId: true,
  planId: true,
  periodicity: true,
  priceMinor: true,
  currency: true,
  nextChargeAt: true,
  currentPeriodEnd: true,
  pendingPlanId: true,
  pendingPlanEffectiveAt: true,
  cancelAtPeriodEnd: true,
  autoRenew: true,
  autoChargeConsentAt: true,
  autoChargeRevokedAt: true,
} satisfies Prisma.SubscriptionSelect;

/** Subscriptions read per round: the daily run walks every due row, not just the first page. */
const DUE_BATCH_SIZE = 100;

/** What the charge takes from the period: the persisted values, never a re-price. */
const PERIOD_FOR_CHARGE_SELECT = {
  id: true,
  amountMinor: true,
  currency: true,
  planId: true,
} satisfies Prisma.SubscriptionPeriodSelect;

type PeriodForCharge = Prisma.SubscriptionPeriodGetPayload<{
  select: typeof PERIOD_FOR_CHARGE_SELECT;
}>;

type DueSubscription = Prisma.SubscriptionGetPayload<{ select: typeof DUE_SELECT }>;

/**
 * Facturación diaria de suscripciones.
 *
 * El cron externo ejecuta `npm run subscriptions:daily` una vez al día; no hay
 * scheduler interno. Un cobro automático por período, y solo uno: el período es
 * único por fecha de inicio y el cobro es único por `(period, attempt=1)`, así
 * que dos ejecuciones simultáneas no duplican nada. Sin consentimiento de cobro
 * automático no se abre sesión; la sede puede pagar desde el portal.
 *
 * Una sede que falla no corta el lote: se registra y se sigue con la siguiente.
 */
export class SubscriptionBillingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly logger: AppLogger,
    private readonly gateway: PaymentGateway,
    /**
     * Reloj real e inyectable del intento. La fecha del lote (`now` de
     * `runDailyBilling`) selecciona las vencidas; el lease y la versión de la
     * reserva se leen de aquí, porque el lote puede arrancar minutos antes del
     * momento en que de verdad se abre el checkout.
     */
    private readonly clock: ChargeClock = systemClock,
  ) {}

  /**
   * Daily billing: evaluates the subscriptions due and charges what it must.
   *
   * `now` es la fecha del lote: se captura una vez al arrancar y decide qué
   * suscripciones están vencidas. No fecha la reserva del intento — la pasada
   * puede tardar minutos en llegar a un período concreto y esa hora congelada
   * pondría la reserva fuera del margen antes de nacer.
   */
  async runDailyBilling(
    now: Date = new Date(),
    options: DailyBillingOptions = {},
  ): Promise<DailyBillingSummary> {
    const summary: DailyBillingSummary = {
      evaluated: 0,
      charged: 0,
      skipped: 0,
      expired: 0,
      withoutSession: 0,
    };
    const dryRun = options.dryRun === true;

    // Keyset pagination on the values **as read** `(nextChargeAt, id)`: a first
    // page of venues that are waiting on an external action (no
    // automatic-charge consent, a live session) keeps its `next_charge_at`, so a
    // bare `take: 100` would return exactly the same rows every day and never
    // reach the rest.
    //
    // The boundary is the literal pair of the last row of the previous page, not
    // Prisma's `cursor`: this run mutates the rows it visits (expiring one sets
    // `next_charge_at = NULL`), and `cursor` re-reads the row's current sort
    // values. A row that expires while being the last of a full page would make
    // the next page resolve against NULL and silently skip everything after it.
    let after: { nextChargeAt: Date; id: string } | null = null;
    for (;;) {
      const due: DueSubscription[] = await this.prisma.subscription.findMany({
        where: {
          status: SubscriptionStatus.active,
          nextChargeAt: { lte: now },
          ...(after === null
            ? {}
            : {
                OR: [
                  { nextChargeAt: { gt: after.nextChargeAt } },
                  { nextChargeAt: after.nextChargeAt, id: { gt: after.id } },
                ],
              }),
        },
        orderBy: [{ nextChargeAt: 'asc' }, { id: 'asc' }],
        take: DUE_BATCH_SIZE,
        select: DUE_SELECT,
      });

      for (const subscription of due) {
        summary.evaluated += 1;
        await this.billOne(subscription, summary, dryRun);
      }

      if (due.length < DUE_BATCH_SIZE) break;
      const last = due[due.length - 1];
      // `nextChargeAt: { lte: now }` already excludes NULL rows.
      after = { nextChargeAt: last.nextChargeAt!, id: last.id };
    }

    return summary;
  }

  private async billOne(
    subscription: DueSubscription,
    summary: DailyBillingSummary,
    dryRun: boolean,
  ): Promise<void> {
    try {
      await this.billSubscription(subscription, summary, dryRun);
    } catch (error) {
      this.logger.raw.warn(
        {
          event: 'subscription_daily_failed',
          subscriptionId: subscription.id,
          reason: reasonOf(error),
        },
        'subscription_daily_failed',
      );
      summary.skipped += 1;
    }
  }

  /**
   * One due subscription: end of cycle, period materialisation and the single
   * automatic charge of that period.
   */
  private async billSubscription(
    subscription: DueSubscription,
    summary: DailyBillingSummary,
    dryRun: boolean,
  ): Promise<void> {
    if (subscription.cancelAtPeriodEnd) {
      if (dryRun) {
        summary.expired += 1;
        return;
      }
      const applied = await this.expireAndFree(subscription);
      summary[applied ? 'expired' : 'skipped'] += 1;
      return;
    }

    if (!subscription.currentPeriodEnd) {
      summary.skipped += 1;
      return;
    }

    const periodStart = subscription.currentPeriodEnd;
    const periodicity = subscription.periodicity as Periodicity;
    const planForPeriod = applyPendingPlan(subscription, periodStart);
    const amountMinor =
      planForPeriod === FREE_PLAN_ID ? 0n : priceFor(planForPeriod, periodicity);

    const period = await this.ensurePeriod(
      subscription,
      periodStart,
      addPeriod(periodStart, periodicity),
      amountMinor,
      planForPeriod,
      dryRun,
    );
    if (!period) {
      summary.skipped += 1;
      return;
    }

    // Reserva del intento antes del gateway: `(period, attempt)` es único, así
    // que dos pasadas solapadas no abren dos sesiones. El margen de reclamo se
    // mide con el reloj real; la hora del lote solo selecciona las vencidas.
    const reservation = await loadDailyReservation(this.prisma, period.id, this.clock());
    if (reservation.blocked) {
      summary.skipped += 1;
      return;
    }

    // El consentimiento y el importe se leen del lote; se reconfirman justo
    // antes de abrir la sesión (más abajo, contra la fila actual).
    if (!acceptsAutomaticCharge(subscription, period.amountMinor)) {
      summary.withoutSession += 1;
      return;
    }

    if (dryRun) {
      // No session, no charge, no event: the round only reports the intent.
      summary.charged += 1;
      return;
    }

    const outcome = await openDailyChargeAttempt(
      {
        prisma: this.prisma,
        config: this.config,
        logger: this.logger,
        gateway: this.gateway,
        clock: this.clock,
      },
      {
        subscriptionId: subscription.id,
        period,
        periodStart,
        reservation: reservation.row,
      },
    );
    summary[outcome] += 1;
  }

  /**
   * End of cycle without renewal: expired, no next charge, venue back to Free.
   *
   * The status flip, its event and the establishment's plan go in one
   * transaction: a crash between them would leave the venue paying nothing
   * while still holding the paid plan's capabilities.
   *
   * The flip is conditional on `active` **and re-validates the cycle and the
   * cancellation it was decided on**: the row read in the batch may be stale by
   * the time this runs. A venue that re-enabled the renewal, or that already
   * paid into a new cycle (which moves `current_period_end`), is no longer due
   * and must not be expired here. Two overlapping runs also serialize: the
   * second one blocks on the row lock, sees the row already expired and writes
   * nothing, so the event and the plan sync happen exactly once.
   */
  private async expireAndFree(
    subscription: DueSubscription,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.subscription.updateMany({
        where: {
          id: subscription.id,
          status: SubscriptionStatus.active,
          cancelAtPeriodEnd: true,
          currentPeriodEnd: subscription.currentPeriodEnd,
        },
        data: {
          status: SubscriptionStatus.expired,
          nextChargeAt: null,
          pendingPlanId: null,
          pendingPlanEffectiveAt: null,
          autoRenew: false,
          recontractClaimedAt: null,
        },
      });
      if (count === 0) return false;

      await logSubscriptionEvent(
        tx,
        subscription.id,
        'subscription_expired',
        null,
      );
      await syncEstablishmentPlan(
        tx,
        subscription.establishmentId,
        FREE_PLAN_ID,
      );
      return true;
    });
  }

  /**
   * The period row is unique per start date: a concurrent run that created it
   * first wins and this run reuses it instead of duplicating the cycle.
   *
   * The returned row is the source of truth for the charge — its amount, its
   * currency and the plan it was priced for — so a re-priced subscription can
   * never change what an already-opened period owes.
   *
   * In `dryRun` an absent period is not created: the round reports what it
   * would do and leaves the row untouched.
   */
  private async ensurePeriod(
    subscription: DueSubscription,
    startsAt: Date,
    endsAt: Date,
    amountMinor: bigint,
    planId: string,
    dryRun: boolean,
  ): Promise<PeriodForCharge | null> {
    const key = { subscriptionId: subscription.id, startsAt };
    const existing = await this.prisma.subscriptionPeriod.findUnique({
      where: { subscriptionId_startsAt: key },
      select: PERIOD_FOR_CHARGE_SELECT,
    });
    if (existing) return existing;
    if (dryRun) {
      return {
        id: DRY_RUN_PERIOD_ID,
        amountMinor,
        currency: subscription.currency,
        planId,
      };
    }

    try {
      const created = await this.prisma.subscriptionPeriod.create({
        data: {
          subscriptionId: subscription.id,
          startsAt,
          endsAt,
          dueAt: startsAt,
          amountMinor,
          currency: subscription.currency,
          planId,
          status: SubscriptionPeriodStatus.pending,
        },
        select: { id: true },
      });
      return {
        id: created.id,
        amountMinor,
        currency: subscription.currency,
        planId,
      };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return this.prisma.subscriptionPeriod.findUnique({
        where: { subscriptionId_startsAt: key },
        select: PERIOD_FOR_CHARGE_SELECT,
      });
    }
  }
}

/** A scheduled change applies only once the new period starts. */
function applyPendingPlan(
  subscription: DueSubscription,
  periodStart: Date,
): string {
  const applyPending =
    subscription.pendingPlanId !== null &&
    subscription.pendingPlanEffectiveAt !== null &&
    subscription.pendingPlanEffectiveAt.getTime() <= periodStart.getTime();
  return applyPending ? subscription.pendingPlanId! : subscription.planId;
}