import { Injectable } from '@nestjs/common';
import { BillingPeriodicity, Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import { priceFor } from './plan-catalog';
import { subscriptionSettings } from './subscription-settings';
import { master } from './transfer-reports.service';

interface Campaign {
  code: string;
  planId: string;
  percent: number;
  maxUses: number;
  minimumPaid: number;
  recoveredOnly: boolean;
  periodicity?: BillingPeriodicity;
  showOnRecovery?: boolean;
  startsAt: string;
  endsAt: string;
}

type LockedCampaign = NonNullable<Awaited<ReturnType<typeof lockCoupon>>['campaign']>;
type LockedContract = NonNullable<Awaited<ReturnType<typeof lockCoupon>>['contract']>;

function unavailable() {
  return new AppError(
    409,
    'COUPON_UNAVAILABLE',
    'Cupón agotado, fuera de vigencia o no aplicable a esta renovación.',
  );
}

/** Estado del contrato, moneda y vigencia que exige la campaña para canjearse. */
function couponRedeemable(
  campaign: LockedCampaign,
  contract: LockedContract,
  now: Date,
): boolean {
  return (
    contract.status === 'active' &&
    !contract.cancelAtPeriodEnd &&
    contract.currency === subscriptionSettings().currency &&
    campaign.startsAt <= now &&
    campaign.endsAt > now
  );
}

@Injectable()
export class BillingCampaignsService {
  constructor(private readonly prisma: PrismaService) {}

  private async requireMaster(actor: string): Promise<void> {
    const masterUser = await this.prisma.user.findFirst({
      where: { ...master, id: actor },
      select: { id: true },
    });
    if (!masterUser) {
      throw new AppError(403, 'MASTER_REQUIRED', 'Solo el Maestro puede gestionar campañas.');
    }
  }

  async list(actor: string) {
    await this.requireMaster(actor);
    const { listLimit } = subscriptionSettings();
    return this.prisma.billingCampaign.findMany({
      select: {
        id: true,
        code: true,
        percent: true,
        maxUses: true,
        minimumPaid: true,
        recoveredOnly: true,
        periodicity: true,
        showOnRecovery: true,
        startsAt: true,
        endsAt: true,
        planId: true,
        _count: { select: { redemptions: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: listLimit,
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
          periodicity: dto.periodicity ?? null,
          showOnRecovery: dto.showOnRecovery ?? false,
          createdBy: actor,
        },
        select: { id: true },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw unavailable();
      }
      throw error;
    }
  }

  async offers(establishmentId: string, now = new Date()) {
    const { recoveryOfferLimit } = subscriptionSettings();
    const contract = await this.prisma.subscription.findUnique({
      where: { establishmentId },
      select: {
        id: true,
        status: true,
        planId: true,
        periodicity: true,
        pendingPlanId: true,
        cancelAtPeriodEnd: true,
        currentPeriodEnd: true,
        events: { where: { type: 'subscription_paused' }, select: { id: true }, take: 1 },
        _count: { select: { periods: { where: { status: 'paid' } } } },
      },
    });
    if (
      !contract ||
      !['active', 'paused'].includes(contract.status) ||
      contract.cancelAtPeriodEnd ||
      !contract.events.length
    ) {
      return [];
    }
    const reserved = await hasReservedCoupon(
      this.prisma,
      contract.id,
      contract.currentPeriodEnd,
    );
    if (reserved) return [];
    const rows = await this.prisma.billingCampaign.findMany({
      where: {
        showOnRecovery: true,
        recoveredOnly: true,
        planId: contract.pendingPlanId ?? contract.planId,
        OR: [{ periodicity: null }, { periodicity: contract.periodicity }],
        startsAt: { lte: now },
        endsAt: { gt: now },
        redemptions: { none: { subscriptionId: contract.id } },
        minimumPaid: { lte: contract._count.periods },
      },
      select: {
        code: true,
        percent: true,
        endsAt: true,
        maxUses: true,
        _count: { select: { redemptions: true } },
      },
      orderBy: { endsAt: 'asc' },
    });
    return rows
      .filter((row) => row._count.redemptions < row.maxUses)
      .slice(0, recoveryOfferLimit)
      .map(({ code, percent, endsAt }) => ({ code, percent, endsAt }));
  }

  async redeem(venue: string, actor: string, raw: string) {
    const code = raw.toUpperCase();
    return this.prisma.$transaction(async (tx) => {
      const { campaign, contract } = await lockCoupon(tx, venue, code);
      const now = new Date();
      const dueAt = contract?.currentPeriodEnd;
      if (
        !campaign ||
        !contract ||
        !dueAt ||
        dueAt <= now ||
        !couponRedeemable(campaign, contract, now)
      ) {
        throw unavailable();
      }
      const planId =
        contract.pendingPlanId &&
        contract.pendingPlanEffectiveAt &&
        contract.pendingPlanEffectiveAt <= dueAt
          ? contract.pendingPlanId
          : contract.planId;
      const periodicityChanged =
        campaign.periodicity && campaign.periodicity !== contract.periodicity;
      if (periodicityChanged || campaign.planId !== planId) throw unavailable();
      return this.reserve(tx, {
        actor,
        campaign,
        contract: { ...contract, dueAt },
        planId,
        now,
      });
    });
  }

  private async reserve(
    tx: Prisma.TransactionClient,
    input: {
      actor: string;
      campaign: LockedCampaign;
      contract: LockedContract & { dueAt: Date };
      planId: string;
      now: Date;
    },
  ) {
    const { actor, campaign, contract, planId, now } = input;
    const { dueAt } = contract;
    if (dueAt <= now) throw unavailable();
    const subscriptionId = contract.id;
    const used = await tx.billingRedemption.findFirst({
      where: { subscriptionId, OR: [{ dueAt }, { campaignId: campaign.id }] },
    });
    if (used && used.campaignId === campaign.id && used.dueAt.getTime() === dueAt.getTime()) {
      return { dueAt, amountMinor: used.amountMinor.toString() };
    }
    const exhausted = campaign._count.redemptions >= campaign.maxUses;
    const periodExists = await tx.subscriptionPeriod.findFirst({
      where: { subscriptionId, startsAt: dueAt },
    });
    const paidPeriods = await tx.subscriptionPeriod.count({
      where: { subscriptionId, status: 'paid' },
    });
    const recovered =
      !campaign.recoveredOnly ||
      Boolean(
        await tx.subscriptionEvent.findFirst({
          where: { subscriptionId, type: 'subscription_paused' },
        }),
      );
    if (
      used ||
      exhausted ||
      periodExists ||
      paidPeriods < campaign.minimumPaid ||
      !recovered
    ) {
      throw unavailable();
    }
    const baseMinor = priceFor(planId, contract.periodicity);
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
  }
}

async function lockCoupon(tx: Prisma.TransactionClient, venue: string, code: string) {
  await tx.$queryRaw`SELECT id FROM billing_campaigns WHERE code=${code} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM subscriptions WHERE establishment_id=${venue}::uuid FOR UPDATE`;
  const campaign = await tx.billingCampaign.findUnique({
    where: { code },
    include: { _count: { select: { redemptions: true } } },
  });
  const contract = await tx.subscription.findUnique({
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
  return { campaign, contract };
}

async function hasReservedCoupon(db: PrismaService, subscriptionId: string, dueAt: Date | null) {
  if (!dueAt) return false;
  return db.billingRedemption.findUnique({
    where: { subscriptionId_dueAt: { subscriptionId, dueAt } },
    select: { id: true },
  });
}

