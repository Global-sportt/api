import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import { AppConfigService } from '@/config/app-config.service';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import { PrismaService } from '@/prisma/prisma.service';
import { subscriptionSettings } from './subscription-settings';
import { SubscriptionConfirmationsService } from './subscriptions-confirmations.service';
import { master, TRANSFER_CHARGE_PREFIX } from './transfer-reports.service';

interface PendingCharge {
  id: string;
  reference: string;
  providerRef: string | null;
  providerTransactionId: string | null;
  amountMinor: bigint;
  currency: string;
}

@Injectable()
export class SubscriptionReconciliationService {
  private readonly confirmations: SubscriptionConfirmationsService;

  constructor(
    private readonly prisma: PrismaService,
    config: AppConfigService,
    private readonly logger: AppLogger,
    @Inject(PAYMENT_GATEWAY) gateway: PaymentGateway,
  ) {
    this.confirmations = new SubscriptionConfirmationsService(prisma, config, logger, gateway);
  }

  async checkMissing(id: string, actorUserId: string, providerRef: string, now = new Date()) {
    const masterUser = await this.prisma.user.findFirst({
      where: { ...master, id: actorUserId },
      select: { id: true },
    });
    if (!masterUser) {
      throw new AppError(
        403,
        'MASTER_REQUIRED',
        'Solo el Maestro puede consultar la referencia externa.',
      );
    }
    const charge = await this.prisma.subscriptionCharge.findFirst({
      where: {
        id,
        status: { in: ['pending', 'failed'] },
        providerTransactionId: null,
        providerRef: null,
        NOT: { reference: { startsWith: TRANSFER_CHARGE_PREFIX } },
      },
      select: {
        reference: true,
        providerTransactionId: true,
        subscriptionId: true,
        amountMinor: true,
        currency: true,
      },
    });
    if (!charge) {
      throw new AppError(
        409,
        'CHARGE_CHANGED',
        'Actualiza el estado del pago antes de conciliar.',
      );
    }
    const subscriptionId = charge.subscriptionId;
    await this.recordEvent(subscriptionId, actorUserId, 'provider_verification_requested', {
      chargeId: id,
    });
    const result = await this.confirmations.reconcilePending({ ...charge, providerRef }, now);
    await this.recordEvent(subscriptionId, actorUserId, 'provider_verification_finished', {
      chargeId: id,
      result,
    });
    return { result };
  }

  async run(now = new Date()) {
    const { pageSize, reconciliationStaleMs } = subscriptionSettings();
    const counts = { processed: 0, mismatch: 0, pending: 0, unavailable: 0, errors: 0 };
    const unverified = await this.prisma.subscriptionCharge.count({
      where: {
        status: 'pending',
        providerRef: null,
        updatedAt: { lte: new Date(now.getTime() - reconciliationStaleMs) },
      },
    });
    let after: string | undefined;
    for (;;) {
      const page = await this.prisma.subscriptionCharge.findMany({
        where: {
          status: 'pending',
          providerRef: { not: null },
          ...(after ? { id: { gt: after } } : {}),
        },
        select: {
          id: true,
          reference: true,
          providerRef: true,
          providerTransactionId: true,
          amountMinor: true,
          currency: true,
        },
        orderBy: { id: 'asc' },
        take: pageSize,
      });
      for (const charge of page) {
        await this.reconcile(counts, charge, now);
        after = charge.id;
      }
      if (page.length < pageSize) break;
    }
    const report = { ...counts, unverified };
    if (unverified) this.logger.raw.warn(report, 'subscription_unverified_sessions');
    this.logger.raw.info(report, 'subscription_reconciliation');
    return report;
  }

  private async reconcile(
    counts: Record<'processed' | 'mismatch' | 'pending' | 'unavailable' | 'errors', number>,
    charge: PendingCharge,
    now: Date,
  ) {
    try {
      const result = await this.confirmations.reconcilePending(charge, now);
      counts[result]++;
      if (result === 'mismatch' || result === 'unavailable') {
        this.logger.raw.warn({ chargeId: charge.id, result }, 'subscription_reconciliation_alert');
      }
    } catch {
      counts.errors++;
      this.logger.raw.warn(
        { chargeId: charge.id, result: 'error' },
        'subscription_reconciliation_alert',
      );
    }
  }

  private recordEvent(
    subscriptionId: string,
    actorUserId: string,
    type: string,
    metadata: Record<string, string>,
  ) {
    return this.prisma.subscriptionEvent.create({
      data: { subscriptionId, actorUserId, type, metadata },
    });
  }
}

