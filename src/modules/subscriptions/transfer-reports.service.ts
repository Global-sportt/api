import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SYSTEM_KEY_PLATFORM_ADMIN } from '@/common/authz/permissions';
import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import { AppConfigService } from '@/config/app-config.service';
import { MailTransport } from '@/modules/auth/services/mail-transport.service';
import { PrismaService } from '@/prisma/prisma.service';
import { lockPeriod } from './payment-reservation';
import { approvePaidPeriod, lockCharge } from './subscriptions-confirmations.service';
import { subscriptionSettings } from './subscription-settings';

export const master = {
  status: 'active',
  globalGroups: {
    some: {
      group: {
        systemKey: SYSTEM_KEY_PLATFORM_ADMIN,
        permissions: { some: { scope: 'platform', permission: { code: 'plan:manage' } } },
      },
    },
  },
} satisfies Prisma.UserWhereInput;

const VERIFIED_TRANSFER = 'verified_transfer';
export const TRANSFER_CHARGE_PREFIX = 'bank_';

function conflict() {
  return new AppError(
    409,
    'TRANSFER_REVIEW_CONFLICT',
    'Verifica el período, la referencia bancaria y los pagos en curso.',
  );
}

async function lockReportTarget(tx: Prisma.TransactionClient, periodId: string, venue?: string) {
  const hint = await tx.subscriptionPeriod.findFirst({
    where: { id: periodId, ...(venue ? { subscription: { establishmentId: venue } } : {}) },
    select: { subscriptionId: true },
  });
  if (!hint) throw new AppError(404, 'PERIOD_NOT_FOUND', 'Período no encontrado.');
  // Suscripción → período, el orden común del módulo (ver `payment-reservation.ts`):
  // el cargo del ingreso verificado nace después, dentro de esta misma
  // transacción, así que ninguna otra puede tenerlo bloqueado.
  await lockPeriod(tx, hint.subscriptionId, periodId);
  return tx.subscriptionPeriod.findUniqueOrThrow({
    where: { id: periodId },
    select: {
      id: true,
      amountMinor: true,
      currency: true,
      subscriptionId: true,
      status: true,
      startsAt: true,
      subscription: { select: { status: true, currentPeriodEnd: true } },
    },
  });
}

function payable(p: Awaited<ReturnType<typeof lockReportTarget>>) {
  const { currency } = subscriptionSettings();
  const currentPeriodMatches =
    p.subscription.status === 'pending_payment' ||
    !p.subscription.currentPeriodEnd ||
    p.subscription.currentPeriodEnd.getTime() === p.startsAt.getTime();
  return (
    ['pending', 'failed'].includes(p.status) &&
    p.amountMinor > 0n &&
    p.currency === currency &&
    p.subscription.status !== 'expired' &&
    currentPeriodMatches
  );
}

@Injectable()
export class TransferReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailTransport,
    private readonly config: AppConfigService,
    private readonly logger: AppLogger,
  ) {}

  async report(venue: string, actor: string, periodId: string, reference: string) {
    const bankReference = reference.toUpperCase();
    const result = await this.prisma.$transaction(async (tx) => {
      const p = await lockReportTarget(tx, periodId, venue);
      if (!payable(p)) throw conflict();
      const previous = await tx.subscriptionTransferReport.findFirst({
        where: { periodId, OR: [{ status: 'pending' }, { bankReference }] },
        select: { id: true, status: true, bankReference: true },
      });
      if (previous) {
        if (previous.bankReference !== bankReference || previous.status !== 'pending') {
          throw conflict();
        }
        return { id: previous.id, fresh: false };
      }
      const { id } = await tx.subscriptionTransferReport.create({
        data: {
          periodId,
          bankReference,
          amountMinor: p.amountMinor,
          currency: p.currency,
        },
      });
      await tx.subscriptionEvent.create({
        data: {
          subscriptionId: p.subscriptionId,
          actorUserId: actor,
          type: 'transfer_reported',
          metadata: { reportId: id, periodId },
        },
      });
      return { id, fresh: true };
    });
    if (result.fresh)
      await this.notify(result.id).catch(() =>
        this.logger.raw.warn({ reportId: result.id }, 'transfer_alert_failed'),
      );
    return { id: result.id, status: 'pending' };
  }

  async pending(actor: string) {
    await this.requireMaster(this.prisma, actor);
    const { listLimit } = subscriptionSettings();
    const rows = await this.prisma.subscriptionTransferReport.findMany({
      where: { status: 'pending' },
      orderBy: { createdAt: 'asc' },
      take: listLimit,
      select: {
        id: true,
        bankReference: true,
        amountMinor: true,
        currency: true,
        createdAt: true,
        period: {
          select: {
            status: true,
            startsAt: true,
            subscription: { select: { establishment: { select: { name: true } } } },
          },
        },
      },
    });
    return rows.map(({ period, amountMinor, ...item }) => ({
      ...item,
      amountMinor: amountMinor.toString(),
      venue: period.subscription.establishment.name,
      startsAt: period.startsAt,
      periodStatus: period.status,
    }));
  }

  async decide(actor: string, id: string, approve: boolean, now = new Date()) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.requireMaster(tx, actor);
        const initial = await tx.subscriptionTransferReport.findUnique({
          where: { id },
          select: { periodId: true },
        });
        if (!initial) throw new AppError(404, 'TRANSFER_NOT_FOUND', 'Reporte no encontrado.');
        const p = await lockReportTarget(tx, initial.periodId);
        const report = await tx.subscriptionTransferReport.findUnique({ where: { id } });
        if (!report) throw new AppError(404, 'TRANSFER_NOT_FOUND', 'Reporte no encontrado.');
        const status = approve ? 'approved' : 'rejected';
        if (report.status === status) return { status };
        const mismatched = p.amountMinor !== report.amountMinor || p.currency !== report.currency;
        if (approve && mismatched) throw conflict();
        const changed = await tx.subscriptionTransferReport.updateMany({
          where: { id, status: 'pending' },
          data: { status, reviewedAt: now },
        });
        if (!changed.count) throw conflict();
        // El ingreso verificado se registra siempre; solo un período pagable lo
        // aplica al contrato. Un período cerrado (por ejemplo, cancelado durante
        // la gracia) conserva el cargo sin aplicar y su evento de conciliación.
        if (approve) {
          if (payable(p)) await this.settle(tx, p, id, now);
          else await this.settleClosedPeriod(tx, p, id, now);
        }
        await tx.subscriptionEvent.create({
          data: {
            subscriptionId: p.subscriptionId,
            actorUserId: actor,
            type: 'transfer_' + status,
            metadata: { reportId: id, periodId: p.id, amountMinor: p.amountMinor.toString() },
          },
        });
        return { status };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw conflict();
      throw error;
    }
  }

  private async settle(
    tx: Prisma.TransactionClient,
    p: Awaited<ReturnType<typeof lockReportTarget>>,
    id: string,
    now: Date,
  ) {
    const active = await tx.subscriptionCharge.findFirst({
      where: {
        periodId: p.id,
        OR: [
          { status: { in: ['paid', 'paid_unmatched'] } },
          { status: 'pending', providerTransactionId: { not: null } },
        ],
      },
    });
    if (active) throw conflict();
    const reference = await this.createTransferCharge(tx, p, id);
    const charge = await lockCharge(tx, reference);
    const outcome = await approvePaidPeriod(tx, charge, now, {
      providerStatus: VERIFIED_TRANSFER,
    });
    if (outcome.reason !== null) throw conflict();
  }

  /**
   * Ingreso verificado sobre un período que la sede ya no debe (cerrado o de un
   * contrato superado): se conserva el cargo sin aplicar y el evento de
   * conciliación, sin reactivar la suscripción ni conceder otro período.
   */
  private async settleClosedPeriod(
    tx: Prisma.TransactionClient,
    p: Awaited<ReturnType<typeof lockReportTarget>>,
    id: string,
    now: Date,
  ) {
    const reference = await this.createTransferCharge(tx, p, id, {
      status: 'paid_unmatched',
      confirmedAt: now,
      providerStatus: VERIFIED_TRANSFER,
    });
    await tx.subscriptionEvent.create({
      data: {
        subscriptionId: p.subscriptionId,
        actorUserId: null,
        type: 'payment_requires_reconciliation',
        metadata: {
          reference,
          reason: 'period_closed',
          periodId: p.id,
          reportId: id,
          amountMinor: p.amountMinor.toString(),
        },
      },
    });
  }

  /** Cargo del ingreso verificado, con el siguiente intento del período. */
  private async createTransferCharge(
    tx: Prisma.TransactionClient,
    p: Awaited<ReturnType<typeof lockReportTarget>>,
    id: string,
    state: { status?: 'paid_unmatched'; confirmedAt?: Date; providerStatus?: string } = {},
  ): Promise<string> {
    const last = await tx.subscriptionCharge.findFirst({
      where: { periodId: p.id },
      orderBy: { attempt: 'desc' },
      select: { attempt: true },
    });
    const reference = TRANSFER_CHARGE_PREFIX + id;
    await tx.subscriptionCharge.create({
      data: {
        periodId: p.id,
        subscriptionId: p.subscriptionId,
        reference,
        amountMinor: p.amountMinor,
        currency: p.currency,
        attempt: (last?.attempt ?? 0) + 1,
        ...state,
      },
    });
    return reference;
  }

  private async requireMaster(tx: Prisma.TransactionClient, id: string) {
    const masterUser = await tx.user.findFirst({
      where: { id, ...master },
      select: { id: true },
    });
    if (!masterUser) {
      throw new AppError(403, 'MASTER_REQUIRED', 'Se requiere el permiso del Maestro.');
    }
  }

  private async notify(reportId: string) {
    const users = await this.prisma.user.findMany({
      where: { ...master, emailVerifiedAt: { not: null } },
      select: { email: true },
    });
    if (!users.length || !this.mail.isConfigured) {
      this.logger.raw.warn({ reportId }, 'transfer_alert_unavailable');
      return;
    }
    const url = new URL('/panel/admin/planes', this.config.env.WEB_APP_URL).href;
    const text =
      'Hay una transferencia por verificar. Comprueba el ingreso en el banco antes de aprobar. ' +
      url;
    for (const user of users) {
      await this.mail
        .deliverStrict(
          {
            to: user.email,
            subject: 'Transferencia pendiente de revisión',
            text,
            html: '<p>' + text.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</p>',
            images: [],
          },
          {
            notConfigured: 'SMTP_DISABLED',
            failed: 'MAIL_FAILED',
            failedMessage: 'No se pudo enviar el aviso.',
          },
        )
        .catch(() => this.logger.raw.warn({ reportId }, 'transfer_alert_uncertain'));
    }
  }
}
