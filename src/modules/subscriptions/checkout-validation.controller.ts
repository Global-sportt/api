import { Controller, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { AppError } from '@/common/errors/app-error';
import { TenantGuard } from '@/common/guards/tenant.guard';
import { PrismaService } from '@/prisma/prisma.service';

@ApiTags('subscriptions', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/subscription')
@UseGuards(TenantGuard, AuthorizationGuard)
export class CheckoutValidationController {
  constructor(private readonly prisma: PrismaService) {}

  @Post('attempts/:chargeId/validate')
  @Authorize('establishment','update')
  async validate(
    @Param('establishmentId',ParseUUIDPipe) establishmentId:string,
    @Param('chargeId',ParseUUIDPipe) id:string,
  ) {
    const row = await this.prisma.$transaction(tx => tx.subscriptionCharge.findFirst({
      where: {
        id, status:'pending', providerRef:null, providerTransactionId:null,
        checkoutSessionId:{not:null}, subscription:{establishmentId,status:{not:'expired'}},
      },
      select:{
        amountMinor:true,currency:true,attempt:true,
        subscription:{select:{status:true,currentPeriodEnd:true,currentPeriodStart:true,planId:true}},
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
    const validPeriod=p && row && s && !p.paidAt && ['pending','failed'].includes(p.status)
      && p.charges[0]?.id===id && p._count.charges===1 && !p.transferReports.length
      && p.amountMinor===row.amountMinor && p.currency===row.currency
      && (s.status==='pending_payment' || !s.currentPeriodEnd || s.currentPeriodEnd.getTime()===p.startsAt.getTime());
    const validUpgrade=q && row && s && q.status==='confirmed' && q.periodEnd>now
      && s.status==='active' && s.planId===q.fromPlanId && q.amountMinor===row.amountMinor && q.currency===row.currency
      && s.currentPeriodStart?.getTime()===q.periodStart.getTime()
      && s.currentPeriodEnd?.getTime()===q.periodEnd.getTime();
    if(!validPeriod && !validUpgrade)throw new AppError(409,'CHECKOUT_NOT_CURRENT',
      'Este intento ya no está disponible. Actualiza el estado de tu plan antes de pagar.');
    return {chargeId:id,valid:true};
  }
}
