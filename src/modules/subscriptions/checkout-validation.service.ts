import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';

@Injectable()
export class CheckoutValidationService {
  constructor(private readonly prisma: PrismaService) {}

  async validate(establishmentId: string, id: string) {
    const row = await this.prisma.$transaction(tx => tx.subscriptionCharge.findFirst({
      where: {
        id, status:'pending', providerRef:null, providerTransactionId:null,
        checkoutSessionId:{not:null}, subscription:{establishmentId,status:{not:'expired'}},
      },
      select:{
        amountMinor:true,currency:true,attempt:true,
        subscription:{select:{status:true,currentPeriodEnd:true,currentPeriodStart:true,planId:true,recontractClaimedAt:true}},
        period:{select:{
          status:true, paidAt:true, startsAt:true, amountMinor:true, currency:true,
          transferReports:{where:{status:'pending'},take:1,select:{id:true}},
          charges:{orderBy:{attempt:'desc'},take:1,select:{id:true}},
          _count:{select:{charges:{where:{status:{in:['paid','paid_unmatched','pending']}}}}},
        }},
        quote:{select:{status:true,periodEnd:true,periodStart:true,fromPlanId:true,
          amountMinor:true,currency:true}},
      },
    }),{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
    const p=row?.period;
    const q=row?.quote;
    const s=row?.subscription;
    const now=new Date();
    // Mientras una recontratación está en vuelo el contrato sigue en
    // `pending_payment` y el período que sigue en pie es el del contrato
    // anterior: cobrarlo dejaría a la sede pagando dos contratos. La misma
    // frontera temporal que aplica `assertPeriodOfCurrentContract` decide aquí.
    const claimedAt=s?.recontractClaimedAt ?? null;
    const validPeriod=p && row && s && !p.paidAt && ['pending','failed'].includes(p.status)
      && p.charges[0]?.id===id && p._count.charges===1 && !p.transferReports.length
      && p.amountMinor===row.amountMinor && p.currency===row.currency
      && (s.status==='pending_payment'
        ? claimedAt===null || p.startsAt.getTime()>=claimedAt.getTime()
        : !s.currentPeriodEnd || s.currentPeriodEnd.getTime()===p.startsAt.getTime());
    const validUpgrade=q && row && s && q.status==='confirmed' && q.periodEnd>now
      && s.status==='active' && s.planId===q.fromPlanId && q.amountMinor===row.amountMinor && q.currency===row.currency
      && s.currentPeriodStart?.getTime()===q.periodStart.getTime()
      && s.currentPeriodEnd?.getTime()===q.periodEnd.getTime();
    if(!validPeriod && !validUpgrade)throw new AppError(409,'CHECKOUT_NOT_CURRENT',
      'Este intento ya no está disponible. Actualiza el estado de tu plan antes de pagar.');
    return {chargeId:id,valid:true};
  }
}
