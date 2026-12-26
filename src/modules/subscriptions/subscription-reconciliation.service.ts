import { AppError } from '@/common/errors/app-error';
import { master } from './transfer-reports.service';
import { Inject, Injectable } from '@nestjs/common';
import { AppLogger } from '@/common/logging/app-logger.service';
import { AppConfigService } from '@/config/app-config.service';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import { PrismaService } from '@/prisma/prisma.service';
import { SubscriptionConfirmationsService } from './subscriptions-confirmations.service';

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

  async checkMissing(id:string,actorUserId:string,providerRef:string,now=new Date()) {
    if(!await this.prisma.user.findFirst({where:{...master,id:actorUserId},select:{id:true}}))
      throw new AppError(403,'MASTER_REQUIRED','Solo el Maestro puede consultar la referencia externa.');
    const charge=await this.prisma.subscriptionCharge.findFirst({
      where:{id,status:{in:['pending','failed']},providerTransactionId:null,providerRef:null,
        NOT:{reference:{startsWith:'bank_'}}},
      select:{reference:true,providerTransactionId:true,subscriptionId:true,amountMinor:true,currency:true},
    });
    if(!charge)throw new AppError(409,'CHARGE_CHANGED','Actualiza el estado del pago antes de conciliar.');
    await this.prisma.subscriptionEvent.create({data:{subscriptionId:charge.subscriptionId,actorUserId,
      type:'provider_verification_requested',metadata:{chargeId:id}}});
    const result=await this.confirmations.reconcilePending({...charge,providerRef},now);
    await this.prisma.subscriptionEvent.create({data:{subscriptionId:charge.subscriptionId,actorUserId,
      type:'provider_verification_finished',metadata:{chargeId:id,result}}});
    return {result};
  }

  async run(now = new Date()) {
    const counts = { processed: 0, mismatch: 0, pending: 0, unavailable: 0, errors: 0 };
    const unverified = await this.prisma.subscriptionCharge.count({
      where: {
        status: 'pending',
        providerRef: null,
        updatedAt: { lte: new Date(now.getTime() - 86400000) },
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
        take: 50,
      });
      for (const charge of page) {
        try {
          const result = await this.confirmations.reconcilePending(charge, now);
          counts[result]++;
          if (result === 'mismatch' || result === 'unavailable') {
            this.logger.raw.warn(
              { chargeId: charge.id, result },
              'subscription_reconciliation_alert',
            );
          }
        } catch {
          counts.errors++;
          this.logger.raw.warn(
            { chargeId: charge.id, result: 'error' },
            'subscription_reconciliation_alert',
          );
        }
        after = charge.id;
      }
      if (page.length < 50) break;
    }
    const report = { ...counts, unverified };
    if (unverified) this.logger.raw.warn(report, 'subscription_unverified_sessions');
    this.logger.raw.info(report, 'subscription_reconciliation');
    return report;
  }
}
