import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { AppError } from '@/common/errors/app-error';
import { priceFor } from './plan-catalog';
import { master } from './transfer-reports.service';

interface Campaign {
  code: string;
  planId: string;
  percent: number;
  maxUses: number;
  minimumPaid: number;
  recoveredOnly: boolean;
  periodicity?:'monthly'|'quarterly'|'yearly';
  showOnRecovery?:boolean;
  startsAt: string;
  endsAt: string;
}
function unavailable() {
  return new AppError(
    409,
    'COUPON_UNAVAILABLE',
    'Cupón agotado, fuera de vigencia o no aplicable a esta renovación.',
  );
}

@Injectable()
export class BillingCampaignsService {
  constructor(private readonly prisma: PrismaService) {}

  private async requireMaster(actor: string) {
    if (
      !(await this.prisma.user.findFirst({ where: { ...master, id: actor }, select: { id: true } }))
    )
      throw new AppError(403, 'MASTER_REQUIRED', 'Solo el Maestro puede gestionar campañas.');
  }

  async list(actor: string) {
    await this.requireMaster(actor);
    return this.prisma.billingCampaign.findMany({
      select: {
        id: true,
        code: true,
        percent: true,
        maxUses: true,
        minimumPaid: true,
        recoveredOnly: true, periodicity:true, showOnRecovery:true,
        startsAt: true,
        endsAt: true,
        planId: true,
        _count: { select: { redemptions: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async create(actor: string, dto: Campaign) {
    await this.requireMaster(actor);
    const startsAt = new Date(dto.startsAt);
    const endsAt = new Date(dto.endsAt);
    if (dto.showOnRecovery && !dto.recoveredOnly) throw unavailable();
    if (!(startsAt < endsAt) || endsAt <= new Date()) throw unavailable();
    try {
      return await this.prisma.billingCampaign.create({
        data: {
          code: dto.code.toUpperCase(),
          startsAt,
          endsAt,
          planId: dto.planId,
          percent: dto.percent,
          maxUses: dto.maxUses,
          minimumPaid: dto.minimumPaid,
          recoveredOnly: dto.recoveredOnly,
          periodicity:dto.periodicity??null,showOnRecovery:dto.showOnRecovery??false,
          createdBy: actor,
        },
        select: { id: true },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw unavailable();
      throw error;
    }
  }

  async offers(establishmentId:string,now=new Date()) {
    const s=await this.prisma.subscription.findUnique({
      where:{establishmentId},select:{id:true,status:true,planId:true,periodicity:true,
        pendingPlanId:true,cancelAtPeriodEnd:true,currentPeriodEnd:true,
        events:{where:{type:'subscription_paused'},select:{id:true},take:1},
        _count:{select:{periods:{where:{status:'paid'}}}}},
    });
    if(!s || !['active','paused'].includes(s.status) || s.cancelAtPeriodEnd || !s.events.length)return [];
    if (await hasReservedCoupon(this.prisma, s.id, s.currentPeriodEnd)) return [];
    const rows=await this.prisma.billingCampaign.findMany({
      where:{showOnRecovery:true,recoveredOnly:true,planId:s.pendingPlanId??s.planId,
        OR:[{periodicity:null},{periodicity:s.periodicity}],startsAt:{lte:now},endsAt:{gt:now},
        redemptions:{none:{subscriptionId:s.id}},minimumPaid:{lte:s._count.periods}},
      select:{code:true,percent:true,endsAt:true,maxUses:true,_count:{select:{redemptions:true}}},
      orderBy:{endsAt:'asc'},
    });
    return rows.filter(row=>row._count.redemptions<row.maxUses).slice(0,5)
      .map(({code,percent,endsAt})=>({code,percent,endsAt}));
  }

  async redeem(venue: string, actor: string, raw: string) {
    const code = raw.toUpperCase();
    return this.prisma.$transaction(async (tx) => {
      const {campaign,s}=await lockCoupon(tx,venue,code);
      const now = new Date();
      const dueAt = s?.currentPeriodEnd;
      if (
        !campaign ||
        !s ||
        !dueAt ||
        dueAt <= now ||
        s.status !== 'active' ||
        s.cancelAtPeriodEnd ||
        s.currency !== 'COP' ||
        campaign.startsAt > now ||
        campaign.endsAt <= now
      )
        throw unavailable();
      const planId =
        s.pendingPlanId && s.pendingPlanEffectiveAt && s.pendingPlanEffectiveAt <= dueAt
          ? s.pendingPlanId
          : s.planId;
      if ((campaign.periodicity && campaign.periodicity!==s.periodicity) || campaign.planId !== planId) throw unavailable();
      const subscriptionId = s.id;
      const used = await tx.billingRedemption.findFirst({
        where: { subscriptionId, OR: [{ dueAt }, { campaignId: campaign.id }] },
      });
      if (used && used.campaignId === campaign.id && used.dueAt.getTime() === dueAt.getTime())
        return { dueAt, amountMinor: used.amountMinor.toString() };
      if (
        used ||
        campaign._count.redemptions >= campaign.maxUses ||
        (await tx.subscriptionPeriod.findFirst({ where: { subscriptionId, startsAt: dueAt } })) ||
        (await tx.subscriptionPeriod.count({ where: { subscriptionId, status: 'paid' } })) <
          campaign.minimumPaid ||
        (campaign.recoveredOnly &&
          !(await tx.subscriptionEvent.findFirst({
            where: { subscriptionId, type: 'subscription_paused' },
          })))
      )
        throw unavailable();
      const baseMinor = priceFor(planId, s.periodicity);
      const amountMinor = baseMinor - (baseMinor * BigInt(campaign.percent)) / 100n;
      await tx.billingRedemption.create({
        data: { subscriptionId, planId, campaignId: campaign.id, dueAt, amountMinor, baseMinor },
      });
      await tx.subscriptionEvent.create({
        data: {
          subscriptionId,
          actorUserId: actor,
          type: 'coupon_reserved',
          metadata: {
            campaignId: campaign.id,
            planId,
            baseMinor: baseMinor.toString(),
            amountMinor: amountMinor.toString(),
            dueAt: dueAt.toISOString(),
          },
        },
      });
      return { dueAt, amountMinor: amountMinor.toString() };
    });
  }
}

async function lockCoupon(tx:Prisma.TransactionClient,venue:string,code:string) {
      await tx.$queryRaw`SELECT id FROM billing_campaigns WHERE code=${code} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM subscriptions WHERE establishment_id=${venue}::uuid FOR UPDATE`;
      const campaign = await tx.billingCampaign.findUnique({
        where: { code },
        include: { _count: { select: { redemptions: true } } },
      });
      const s = await tx.subscription.findUnique({
        where: { establishmentId: venue },
        select: {
          id: true,
          currentPeriodEnd: true,
          status: true,
          cancelAtPeriodEnd: true,
          currency: true,
          periodicity: true,
          planId: true,
          pendingPlanId: true,
          pendingPlanEffectiveAt: true,
        },
      });
  return {campaign,s};
}

async function hasReservedCoupon(db: PrismaService, subscriptionId: string, dueAt: Date | null) {
  if (!dueAt) return false;
  return db.billingRedemption.findUnique({
    where: { subscriptionId_dueAt: { subscriptionId, dueAt } },
    select: { id: true },
  });
}
