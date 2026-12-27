import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SYSTEM_KEY_OWNER } from '@/common/authz/permissions';
import { AppLogger } from '@/common/logging/app-logger.service';
import { AppConfigService } from '@/config/app-config.service';
import { MailTransport } from '@/modules/auth/services/mail-transport.service';
import { PrismaService } from '@/prisma/prisma.service';
import { renewalGraceEndsAt } from './billing-cycle';
import { lockSubscription } from './payment-reservation';
import { priceFor } from './plan-catalog';
import { DAY_MS, subscriptionSettings } from './subscription-settings';

const select = {
  id: true,
  establishmentId: true,
  status: true,
  currentPeriodEnd: true,
  pausedAt: true,
  coupons: {
    orderBy: { dueAt: 'desc' },
    take: 1,
    select: { planId: true, amountMinor: true, dueAt: true },
  },
  planId: true,
  pendingPlanId: true,
  pendingPlanEffectiveAt: true,
  cancelAtPeriodEnd: true,
  periodicity: true,
  currency: true,
  priceMinor: true,
  establishment: { select: { name: true } },
  periods: {
    orderBy: { startsAt: 'desc' },
    take: 1,
    select: { id: true, startsAt: true, status: true, amountMinor: true, currency: true },
  },
  charges: {
    orderBy: { updatedAt: 'desc' },
    take: 1,
    select: {
      id: true,
      periodId: true,
      confirmedAt: true,
      amountMinor: true,
      currency: true,
      status: true,
      reference: true,
      updatedAt: true,
    },
  },
} satisfies Prisma.SubscriptionSelect;
type Contract = Prisma.SubscriptionGetPayload<{ select: typeof select }>;
interface Notice {
  key: string;
  title: string;
  detail: string;
}
const date = (at: Date) => {
  const { locale, timezone } = subscriptionSettings();
  return at.toLocaleString(locale, {
    timeZone: timezone,
    dateStyle: 'medium',
    timeStyle: 'short',
  });
};
const money = (amount: bigint, currency: string) => {
  const { locale } = subscriptionSettings();
  return amount.toLocaleString(locale) + ' ' + currency;
};

export function billingNotice(s: Contract, now: Date): Notice | null {
  const { currency, noticeLookaheadDays } = subscriptionSettings();
  const end = s.currentPeriodEnd;
  const charge = s.charges[0];
  if (s.status === 'paused' && s.pausedAt && now.getTime() - s.pausedAt.getTime() < DAY_MS) {
    return {
      key: 'paused:' + s.pausedAt.toISOString(),
      title: 'Plan suspendido',
      detail: 'La sede pasó a Free. Puedes consultar el pago pendiente para recuperar el plan.',
    };
  }
  if (!end || s.status !== 'active' || s.cancelAtPeriodEnd || s.currency !== currency) return null;
  const key = end.toISOString();
  const remaining = end.getTime() - now.getTime();
  if (remaining > 0) {
    const lookaheadMs = noticeLookaheadDays * DAY_MS;
    const stage =
      remaining <= DAY_MS
        ? 'tomorrow'
        : remaining > lookaheadMs - DAY_MS && remaining <= lookaheadMs
          ? 'week'
          : null;
    if (!stage) return null;
    const plan =
      s.pendingPlanId && s.pendingPlanEffectiveAt && s.pendingPlanEffectiveAt <= end
        ? s.pendingPlanId
        : s.planId;
    if (plan === 'free') return null;
    const coupon = s.coupons[0];
    const amount =
      coupon?.dueAt.getTime() === end.getTime() && coupon.planId === plan
        ? coupon.amountMinor
        : priceFor(plan, s.periodicity);
    return {
      key: stage + key,
      title: stage === 'week' ? 'Próxima renovación' : 'Tu plan vence en menos de un día',
      detail:
        'Vencimiento el ' +
        date(end) +
        '. Valor previsto ' +
        money(amount, s.currency) +
        '.' +
        (plan === s.planId && amount !== s.priceMinor
          ? ' El valor anterior fue ' + money(s.priceMinor, s.currency) + '.'
          : ''),
    };
  }
  const period = s.periods[0];
  if (
    !period ||
    period.startsAt.getTime() !== end.getTime() ||
    !['pending', 'failed'].includes(period.status) ||
    period.amountMinor <= 0n
  )
    return null;
  const limit = renewalGraceEndsAt(end);
  if (now >= limit) return null;
  const final = limit.getTime() - now.getTime() <= DAY_MS;
  const rejected = charge?.periodId === period.id && charge.status === 'declined';
  return {
    key: (final ? 'warning:' : rejected ? 'rejection:' : 'grace:') + key,
    title: final
      ? 'Tu período de gracia está por terminar'
      : rejected
        ? 'Pago rechazado. Tu plan sigue en gracia'
        : 'Tu plan está en período de gracia',
    detail:
      'Saldo de ' +
      money(period.amountMinor, period.currency) +
      '. Conservas los beneficios hasta el ' +
      date(limit) +
      '. Si ya pagaste, verifica el estado antes de volver a pagar.',
  };
}

@Injectable()
export class BillingNoticesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly mail: MailTransport,
    private readonly logger: AppLogger,
  ) {}

  async run(now = new Date()) {
    if (!this.config.env.SUBSCRIPTIONS_EMAIL_ENABLED || !this.mail.isConfigured) return;
    await this.sendReceipts(now);
    const { noticeLookaheadDays, pageSize } = subscriptionSettings();
    const lookahead = noticeLookaheadDays * DAY_MS;
    let after: string | undefined;
    for (;;) {
      const rows = await this.prisma.subscription.findMany({
        select,
        where: {
          ...(after ? { id: { gt: after } } : {}),
          OR: [
            { status: 'active', currentPeriodEnd: { lte: new Date(now.getTime() + lookahead) } },
            { pausedAt: { gte: new Date(now.getTime() - DAY_MS) } },
          ],
        },
        orderBy: { id: 'asc' },
        take: pageSize,
      });
      for (const s of rows) {
        after = s.id;
        try {
          const notice = billingNotice(s, now);
          if (notice) await this.notifyOwners(s, notice);
        } catch {
          this.logger.raw.warn({ subscriptionId: s.id }, 'billing_notification_failed');
        }
      }
      if (rows.length < pageSize) break;
    }
  }

  private async sendReceipts(now: Date) {
    const { pageSize } = subscriptionSettings();
    let after: string | undefined;
    for (;;) {
      const rows = await this.prisma.subscriptionCharge.findMany({
        where: {
          status: 'paid',
          confirmedAt: { gte: new Date(now.getTime() - DAY_MS), lte: now },
          ...(after ? { id: { gt: after } } : {}),
        },
        orderBy: { id: 'asc' },
        take: pageSize,
        select: {
          ...select.charges.select,
          period: { select: { startsAt: true, endsAt: true } },
          subscription: {
            select: {
              id: true,
              establishmentId: true,
              establishment: { select: { name: true } },
            },
          },
        },
      });
      for (const row of rows) {
        after = row.id;
        try {
          const coverage = row.period
            ? ` Período del ${date(row.period.startsAt)} al ${date(row.period.endsAt)}.`
            : ' Cambio de plan.';
          const detail =
            `Recibimos ${money(row.amountMinor, row.currency)} el ${date(row.confirmedAt!)}.` +
            ` Referencia ${row.reference}.${coverage} Este comprobante no es una factura electrónica.`;
          await this.notifyOwners(row.subscription, {
            key: 'receipt:' + row.id,
            title: 'Comprobante de pago de tu plan',
            detail,
          });
        } catch {
          this.logger.raw.warn({ chargeId: row.id }, 'billing_receipt_failed');
        }
      }
      if (rows.length < pageSize) break;
    }
  }

  private async notifyOwners(
    s: Pick<Contract, 'id' | 'establishmentId' | 'establishment'>,
    notice: Notice,
  ) {
    const owners = await this.prisma.membership.findMany({
      where: {
        establishmentId: s.establishmentId,
        status: 'active',
        user: { status: 'active', emailVerifiedAt: { not: null } },
        groups: {
          some: { group: { establishmentId: s.establishmentId, systemKey: SYSTEM_KEY_OWNER } },
        },
      },
      select: { userId: true, user: { select: { email: true } } },
    });
    for (const owner of owners) {
      const key = notice.key + ':' + owner.userId;
      if (!(await this.claim(s.id, key))) continue;
      const text =
        s.establishment.name +
        '\n' +
        notice.detail +
        '\nConsulta tu sede en ' +
        new URL('/panel/planes', this.config.env.WEB_APP_URL).href;
      const html =
        '<p>' +
        text
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/\n/g, '<br>') +
        '</p>';
      let type = 'billing_email_sent';
      try {
        await this.mail.deliverStrict(
          { to: owner.user.email, subject: notice.title, text, html, images: [] },
          {
            notConfigured: 'SMTP_DISABLED',
            failed: 'EMAIL_FAILED',
            failedMessage: 'Falló el aviso de renovación.',
          },
        );
      } catch {
        type = 'billing_email_uncertain';
        this.logger.raw.warn({ subscriptionId: s.id }, type);
      }
      await this.prisma.subscriptionEvent.create({
        data: { subscriptionId: s.id, type, metadata: { key } },
      });
    }
  }

  private claim(subscriptionId: string, key: string) {
    return this.prisma.$transaction(async (tx) => {
      await lockSubscription(tx, subscriptionId);
      const type = 'billing_email_reserved';
      if (
        await tx.subscriptionEvent.findFirst({
          where: { subscriptionId, type, metadata: { path: ['key'], equals: key } },
          select: { id: true },
        })
      )
        return false;
      await tx.subscriptionEvent.create({ data: { subscriptionId, type, metadata: { key } } });
      return true;
    });
  }
}
