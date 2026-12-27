import { SubscriptionPeriodStatus, SubscriptionStatus, type Prisma } from '@prisma/client';
import { AppLogger } from '@/common/logging/app-logger.service';
import { AppConfigService } from '@/config/app-config.service';
import type { PaymentGateway } from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
import { addPeriod, DEFAULT_RETRIES, renewalGraceEndsAt } from './billing-cycle';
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
  charges: {where:{status:{in:['pending','paid','paid_unmatched']}},take:2,select:{id:true}},
  transferReports: { where: {status:'pending'},take:1,select:{id:true} },
} satisfies Prisma.SubscriptionPeriodSelect;

type PeriodForCharge = Prisma.SubscriptionPeriodGetPayload<{
  select: typeof PERIOD_FOR_CHARGE_SELECT;
}>;

type DueSubscription = Prisma.SubscriptionGetPayload<{ select: typeof DUE_SELECT }>;

/**
 * Facturación diaria de suscripciones.
 *
 * La API y el comando manual ejecutan el mismo proceso idempotente. Un período por fecha de inicio y un intento por cada
 * referencia de renovación. Los reintentos esperan al menos 24 horas, así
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
      paused: 0,
      errors: 0,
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
      summary.errors += 1;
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

  /** Vencimiento, creación del período y recuperación de intentos rechazados. */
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
    const amountMinor = planForPeriod === FREE_PLAN_ID ? 0n : priceFor(planForPeriod, periodicity);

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

    // El intento puede tener sesión abierta sin haber recibido dinero.
    // Comprobar el plazo antes de omitir sesiones existentes o sin consentimiento.
    // La hora congelada del lote (`now` de `runDailyBilling`) solo selecciona
    // las vencidas: la gracia se mide con el reloj real del intento, porque el
    // lote puede arrancar antes del límite y llegar a esta sede después de las
    // 168 horas.
    const attemptNow = this.clock();
    if (attemptNow >= renewalGraceEndsAt(periodStart)) {
      const paused = dryRun || await this.pauseUnpaid(subscription, period.id, attemptNow);
      summary[paused ? 'paused' : 'skipped'] += 1;
      return;
    }

    await this.openRenewal(subscription, period, periodStart, summary, dryRun);
  }

  private async openRenewal(
    subscription: DueSubscription,
    period: PeriodForCharge,
    periodStart: Date,
    summary: DailyBillingSummary,
    dryRun: boolean,
  ): Promise<void> {
    if (period.transferReports?.length) {
      summary.skipped++;
      return;
    }
    const reservation = await loadDailyReservation(this.prisma, period.id, this.clock());
    const limit = this.config.env.SUBSCRIPTIONS_MAX_RETRIES ?? DEFAULT_RETRIES;
    const otherLiveAttempt=period.charges?.some(charge=>charge.id!==reservation.row?.id);
    if (otherLiveAttempt || reservation.blocked || ((reservation.nextAttempt || reservation.row) &&
      await this.prisma.subscriptionEvent.count({ where: {
        subscriptionId: subscription.id,
        type: { in: ['daily_charge_opened', 'daily_charge_failed'] },
        metadata: { path: ['periodId'], equals: period.id },
      } }) >= limit + 1)) {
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
        nextAttempt: reservation.nextAttempt,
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
  private async pauseUnpaid(
    subscription: DueSubscription,
    periodId: string,
    now: Date,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      // Un webhook que ganó la carrera ya movió currentPeriodEnd. Si gana
      // la pausa, ese webhook puede reactivar después el mismo período.
      const { count } = await tx.subscription.updateMany({
        where: {
          id: subscription.id,
          status: SubscriptionStatus.active,
          currentPeriodEnd: subscription.currentPeriodEnd,
          nextChargeAt: subscription.nextChargeAt,
          cancelAtPeriodEnd: false,
          periods: { some: {
            id: periodId,
            startsAt: subscription.currentPeriodEnd!,
            status: { in: [SubscriptionPeriodStatus.pending, SubscriptionPeriodStatus.failed] },
            paidAt: null,
          } },
        },
        data: { status: SubscriptionStatus.paused, pausedAt: now },
      });
      if (count !== 1) return false;
      await syncEstablishmentPlan(tx, subscription.establishmentId, FREE_PLAN_ID);
      await logSubscriptionEvent(tx, subscription.id, 'subscription_paused', null, {
        reason: 'renewal_overdue', periodId,
      });
      return true;
    });
  }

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
      const price = await renewalPrice(this.prisma, subscription.id, startsAt, planId, amountMinor);
      return {
        id: DRY_RUN_PERIOD_ID,
        charges: [], transferReports: [],
        amountMinor: price,
        currency: subscription.currency,
        planId,
      };
    }

    try {
      return await this.prisma.$transaction(async tx => {
        // La confirmación tardía puede haber movido el inicio del período ya pagado.
        const current = await tx.$queryRaw<{id:string}[]>`
          SELECT id FROM subscriptions WHERE id = ${subscription.id}::uuid
            AND status = 'active' AND current_period_end = ${startsAt}
            AND NOT cancel_at_period_end AND plan_id = ${subscription.planId}
            AND pending_plan_id IS NOT DISTINCT FROM ${subscription.pendingPlanId ?? null}::text
          FOR UPDATE`;
        if (!current.length) return null;
        const price = await renewalPrice(tx, subscription.id, startsAt, planId, amountMinor);
        const created = await tx.subscriptionPeriod.create({
          data: {
            subscriptionId: subscription.id,
            startsAt, endsAt, dueAt: startsAt, amountMinor: price,
            currency: subscription.currency, planId, status: SubscriptionPeriodStatus.pending,
          },
          select: { id: true },
        });
        return { id: created.id, charges: [], transferReports: [], amountMinor: price,
          currency: subscription.currency, planId };
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return this.prisma.subscriptionPeriod.findUnique({
        where: { subscriptionId_startsAt: key },
        select: PERIOD_FOR_CHARGE_SELECT,
      });
    }
  }
}

async function renewalPrice(
  db: Prisma.TransactionClient, subscriptionId: string, dueAt: Date, planId: string, base: bigint,
) {
  const coupon = await db.billingRedemption.findUnique({
    where: { subscriptionId_dueAt: { subscriptionId, dueAt } },
    select: { planId: true, amountMinor: true },
  });
  return coupon?.planId === planId ? coupon.amountMinor : base;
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