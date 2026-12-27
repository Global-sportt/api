import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import { renewalGraceEndsAt } from './billing-cycle';
import { subscriptionSettings } from './subscription-settings';
import { master } from './transfer-reports.service';

const CARD_METHOD = 'DaviPay';
const TRANSFER_METHOD = 'Transferencia verificada';
const VERIFIED_TRANSFER = 'verified_transfer';
const REVIEWED_STATUSES = ['paid', 'paid_unmatched'] as const;
const OPEN_PERIOD_STATUSES = ['failed', 'pending'] as const;
const CHECKABLE_STATUSES = ['pending', 'failed'] as const;

function reasonFor(status: string): string | null {
  if (status === 'declined') return 'Rechazado por el proveedor';
  if (status === 'failed') return 'Intento fallido';
  return null;
}

type ListItem = Prisma.SubscriptionGetPayload<{
  select: {
    id: true;
    planId: true;
    status: true;
    currentPeriodEnd: true;
    currency: true;
    nextChargeAt: true;
    establishment: { select: { name: true } };
    periods: { select: { id: true; amountMinor: true; currency: true; dueAt: true } };
    events: { select: { createdAt: true; metadata: true } };
  };
}>;

@Injectable()
export class BillingAdminService {
  constructor(private readonly prisma: PrismaService) {}

  list(after?: string, now = new Date()) {
    const { pageSize } = subscriptionSettings();
    return this.prisma.$transaction(
      async (tx) => {
        const items = await tx.subscription.findMany({
          where: after ? { id: { gt: after } } : {},
          orderBy: { id: 'asc' },
          take: pageSize + 1,
          select: {
            id: true,
            planId: true,
            status: true,
            currentPeriodEnd: true,
            currency: true,
            nextChargeAt: true,
            establishment: { select: { name: true } },
            periods: {
              where: {
                status: { in: [...OPEN_PERIOD_STATUSES] },
                paidAt: null,
                dueAt: { lte: now },
              },
              orderBy: { startsAt: 'asc' },
              select: { id: true, amountMinor: true, currency: true, dueAt: true },
            },
            events: {
              where: { type: 'billing_incident' },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { createdAt: true, metadata: true },
            },
          },
        });
        const rows = items
          .slice(0, pageSize)
          .map((item) => this.listRow(item, now));
        return {
          rows,
          next: items.length > pageSize ? rows[pageSize - 1].id : null,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  private listRow(item: ListItem, now: Date) {
    const end = item.currentPeriodEnd;
    const overduePeriod = item.periods[0];
    const grace =
      item.status === 'active' &&
      end &&
      end <= now &&
      item.periods.some((period) => period.dueAt.getTime() === end.getTime())
        ? renewalGraceEndsAt(end)
        : null;
    return {
      id: item.id,
      paymentPeriodId:
        item.status !== 'expired' && overduePeriod && overduePeriod.amountMinor > 0n
          ? overduePeriod.id
          : null,
      venue: item.establishment.name,
      plan: item.planId,
      status: grace ? (now < grace ? 'grace' : 'overdue') : item.status,
      end,
      grace,
      nextChargeAt: item.nextChargeAt,
      currency: item.currency,
      debt: item.periods
        .reduce(
          (sum, period) =>
            period.currency === item.currency ? sum + period.amountMinor : sum,
          0n,
        )
        .toString(),
      incident: item.events[0] ?? null,
    };
  }

  async attempts(subscriptionId: string, after?: string) {
    const { pageSize } = subscriptionSettings();
    const items = await this.prisma.subscriptionCharge.findMany({
      where: { subscriptionId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(after ? { cursor: { id: after }, skip: 1 } : {}),
      take: pageSize + 1,
      select: {
        id: true,
        reference: true,
        status: true,
        attempt: true,
        createdAt: true,
        confirmedAt: true,
        amountMinor: true,
        currency: true,
        providerStatus: true,
        providerRef: true,
        providerTransactionId: true,
        statementFeeMinor: true,
      },
    });
    const ids = items.slice(0, pageSize).map((item) => item.id);
    const flags = ids.length
      ? await this.prisma.$queryRaw<Array<{ id: string; category: string }>>`
          SELECT metadata->>'chargeId' AS id, metadata->>'category' AS category
          FROM subscription_events
          WHERE subscription_id = ${subscriptionId}::uuid AND type = 'charge_review'
          AND metadata->>'chargeId' IN (${Prisma.join(ids)})`
      : [];
    return {
      rows: items
        .slice(0, pageSize)
        .map(({ providerStatus, providerRef, providerTransactionId, ...item }) => ({
          reviews: flags
            .filter((flag) => flag.id === item.id)
            .map((flag) => flag.category),
          canCheck:
            !providerRef &&
            !providerTransactionId &&
            (CHECKABLE_STATUSES as readonly string[]).includes(item.status),
          ...item,
          amountMinor: item.amountMinor.toString(),
          statementFeeMinor: item.statementFeeMinor?.toString() ?? null,
          method: providerStatus === VERIFIED_TRANSFER ? TRANSFER_METHOD : CARD_METHOD,
          reason: reasonFor(item.status),
        })),
      next: items.length > pageSize ? items[pageSize - 1].id : null,
    };
  }

  incident(subscriptionId: string, actorUserId: string, category: string) {
    return this.prisma.subscriptionEvent.create({
      data: {
        subscriptionId,
        actorUserId,
        type: 'billing_incident',
        metadata: { category },
      },
      select: { id: true, createdAt: true },
    });
  }

  async reportCharge(id: string, actorUserId: string, category: 'duplicate' | 'refund') {
    return this.prisma.$transaction(async (tx) => {
      await this.assertMaster(tx, actorUserId, 'Solo el Maestro puede marcar un pago.');
      await tx.$queryRaw`SELECT id FROM subscription_charges WHERE id = ${id}::uuid FOR UPDATE`;
      const charge = await tx.subscriptionCharge.findUnique({
        where: { id },
        select: { id: true, subscriptionId: true, status: true },
      });
      if (
        !charge ||
        !(REVIEWED_STATUSES as readonly string[]).includes(charge.status)
      ) {
        throw new AppError(409, 'INVALID_CHARGE_REVIEW', 'Se requiere un pago confirmado.');
      }
      const event = {
        subscriptionId: charge.subscriptionId,
        type: 'charge_review',
        metadata: { chargeId: charge.id, category },
      };
      const select = { id: true, createdAt: true };
      const prior = await tx.subscriptionEvent.findFirst({
        where: { ...event, metadata: { equals: event.metadata } },
        select,
      });
      return prior ?? tx.subscriptionEvent.create({ data: { ...event, actorUserId }, select });
    });
  }

  async recordFee(
    id: string,
    actorUserId: string,
    amount: string,
    previous: string | null,
  ) {
    const { currency } = subscriptionSettings();
    return this.prisma.$transaction(async (tx) => {
      await this.assertMaster(
        tx,
        actorUserId,
        'Solo el Maestro puede registrar comisiones.',
      );
      const fee = BigInt(amount);
      const charge = await tx.subscriptionCharge.findUnique({
        where: { id },
        select: {
          subscriptionId: true,
          currency: true,
          amountMinor: true,
          status: true,
          statementFeeMinor: true,
        },
      });
      if (
        !charge ||
        charge.status !== 'paid' ||
        charge.currency !== currency ||
        fee < 0n ||
        fee > charge.amountMinor
      ) {
        throw new AppError(
          409,
          'INVALID_STATEMENT_FEE',
          'Verifica el pago y el importe del extracto.',
        );
      }
      if (charge.statementFeeMinor === fee) return { statementFeeMinor: amount };
      const updated = await tx.subscriptionCharge.updateMany({
        where: {
          id,
          status: 'paid',
          statementFeeMinor: previous === null ? null : BigInt(previous),
        },
        data: { statementFeeMinor: fee },
      });
      if (!updated.count) {
        throw new AppError(
          409,
          'FEE_CHANGED',
          'La comisión cambió. Actualiza el historial.',
        );
      }
      await tx.subscriptionEvent.create({
        data: {
          subscriptionId: charge.subscriptionId,
          actorUserId,
          type: 'statement_fee_recorded',
          metadata: { chargeId: id, previous, amount },
        },
      });
      return { statementFeeMinor: amount };
    });
  }

  private async assertMaster(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    message: string,
  ): Promise<void> {
    const masterUser = await tx.user.findFirst({
      where: { ...master, id: actorUserId },
      select: { id: true },
    });
    if (!masterUser) throw new AppError(403, 'MASTER_REQUIRED', message);
  }

  private settlement() {
    const { currency } = subscriptionSettings();
    return this.prisma.$queryRaw<Array<{ gross: string; fees: string; net: string; missing: number }>>`
      SELECT COALESCE(SUM(amount_minor) FILTER (WHERE statement_fee_minor IS NOT NULL),0)::text AS gross,
        COALESCE(SUM(statement_fee_minor),0)::text AS fees,
        COALESCE(SUM(amount_minor-statement_fee_minor),0)::text AS net,
        COUNT(*) FILTER (WHERE statement_fee_minor IS NULL)::int AS missing
      FROM subscription_charges WHERE status='paid' AND currency=${currency}`;
  }

  async metrics(now = new Date()) {
    const { currency } = subscriptionSettings();
    const active = this.prisma.subscription.groupBy({
      by: ['periodicity'],
      where: { currency, status: 'active', priceMinor: { gt: 0 } },
      _sum: { priceMinor: true },
      _count: { _all: true },
    });
    const [groups, debt, history, trends, settlement] = await this.prisma.$transaction(
      [
        active,
        this.prisma.subscriptionPeriod.aggregate({
          where: {
            currency,
            status: { in: [...OPEN_PERIOD_STATUSES] },
            dueAt: { lte: now },
            paidAt: null,
          },
          _sum: { amountMinor: true },
        }),
        this.cohortHistory(now),
        this.trends(now),
        this.settlement(),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    const arr = groups.reduce(
      (sum, group) =>
        sum +
        (group._sum.priceMinor ?? 0n) *
          { monthly: 12n, quarterly: 4n, yearly: 1n }[group.periodicity],
      0n,
    );
    const count = groups.reduce((sum, group) => sum + group._count._all, 0);
    const divisor = 12n * BigInt(count);
    return {
      arr: arr.toString(),
      mrr: ((arr + 6n) / 12n).toString(),
      arpu: count ? ((arr + divisor / 2n) / divisor).toString() : null,
      count,
      trends,
      settlement: settlement[0],
      debt: (debt._sum.amountMinor ?? 0n).toString(),
      history,
    };
  }

  private cohortHistory(now: Date) {
    const { currency, timezone } = subscriptionSettings();
    return this.prisma.$queryRaw<MonthlyCohort[]>`
      SELECT to_char(p.due_at AT TIME ZONE ${timezone}::text,'YYYY-MM') AS month,
        COUNT(*) FILTER (WHERE renewal)::int AS renewals,
        COUNT(*) FILTER (WHERE renewal AND p.status='paid')::int AS renewed,
        COUNT(*) FILTER (WHERE rejected)::int AS rejected,
        COUNT(*) FILTER (WHERE rejected AND p.status='paid')::int AS recovered,
        COUNT(*) FILTER (WHERE retried)::int AS retried,
        COUNT(*) FILTER (WHERE retry_paid)::int AS "retryPaid",
        COALESCE(SUM(p.amount_minor) FILTER (WHERE p.status='paid'),0)::text AS collected
      FROM subscription_periods p
      CROSS JOIN LATERAL (
        SELECT bool_or(c.status IN ('failed','declined')) AS rejected,
          bool_or(c.attempt>1) AS retried,
          bool_or(c.attempt>1 AND c.status='paid') AS retry_paid
        FROM subscription_charges c WHERE c.period_id=p.id
      ) attempts
      CROSS JOIN LATERAL (SELECT EXISTS (
        SELECT 1 FROM subscription_periods prev WHERE prev.subscription_id=p.subscription_id
          AND prev.ends_at=p.due_at AND prev.status='paid' AND prev.id<>p.id
      ) AS renewal) prior
      WHERE p.currency=${currency} AND p.status<>'skipped' AND p.amount_minor>0 AND p.due_at<=${now}
      GROUP BY 1 ORDER BY 1 DESC LIMIT 12`;
  }

  private trends(now: Date) {
    const { currency, timezone } = subscriptionSettings();
    return this.prisma.$queryRaw<MonthlyTrend[]>`
      WITH months AS (
        SELECT m, m AT TIME ZONE ${timezone}::text AS start_at,
               (m + interval '1 month') AT TIME ZONE ${timezone}::text AS end_at
        FROM generate_series(
          date_trunc('month',${now}::timestamptz AT TIME ZONE ${timezone}::text) - interval '11 months',
          date_trunc('month',${now}::timestamptz AT TIME ZONE ${timezone}::text), interval '1 month'
        ) m
      )
      SELECT to_char(m,'YYYY-MM') AS month,
        count(DISTINCT p.subscription_id)::int AS opening,
        count(DISTINCT p.subscription_id) FILTER (WHERE EXISTS (
          SELECT 1 FROM subscription_events e WHERE e.subscription_id=p.subscription_id
            AND e.type='subscription_expired' AND e.created_at>=start_at AND e.created_at<end_at AND e.created_at<=${now}
        ))::int AS cancelled,
        count(DISTINCT p.subscription_id) FILTER (WHERE p.ends_at-p.starts_at<interval '360 days')::int AS eligible,
        count(DISTINCT p.subscription_id) FILTER (WHERE p.ends_at-p.starts_at<interval '360 days' AND EXISTS (
          SELECT 1 FROM subscription_periods y WHERE y.subscription_id=p.subscription_id AND y.status='paid'
          AND y.ends_at-y.starts_at>=interval '360 days' AND y.paid_at>=start_at AND y.paid_at<end_at AND y.paid_at<=${now}
        ))::int AS converted
      FROM months LEFT JOIN subscription_periods p ON p.status='paid' AND p.currency=${currency} AND p.amount_minor>0
        AND p.starts_at<=start_at AND p.ends_at>start_at AND p.paid_at<=start_at
      GROUP BY m ORDER BY m DESC`;
  }
}

export interface MonthlyTrend {
  month: string;
  opening: number;
  cancelled: number;
  eligible: number;
  converted: number;
}

export interface MonthlyCohort {
  month: string;
  collected: string;
  renewals: number;
  renewed: number;
  rejected: number;
  recovered: number;
  retried: number;
  retryPaid: number;
}
