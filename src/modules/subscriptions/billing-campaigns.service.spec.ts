import { Prisma } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import { BillingCampaignsService } from './billing-campaigns.service';

/**
 * Campañas del Maestro y cupones de recuperación: reserva única por sede y
 * campaña, sin acumularse ni tocar deudas existentes.
 */

const ACTOR_ID = '9d1c3b2a-5e4f-4a6b-8c7d-1e2f3a4b5c6d';
const VENUE = '7c9e2a10-3b4d-4f6a-8e1c-2d3f4a5b6c7d';
const SUBSCRIPTION_ID = '0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b';
const CAMPAIGN_ID = 'cc1a2b3c-4d5e-4f6a-8b7c-9d0e1f2a3b4c';
const NOW = new Date('2027-01-10T12:00:00.000Z');
const DUE = new Date('2027-02-01T00:00:00.000Z');
const PAST = new Date('2027-01-01T00:00:00.000Z');
const FUTURE = new Date('2027-03-01T00:00:00.000Z');

function campaignRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CAMPAIGN_ID,
    code: 'SAVE10',
    planId: 'basic',
    percent: 10,
    maxUses: 10,
    minimumPaid: 0,
    recoveredOnly: false,
    periodicity: null,
    showOnRecovery: false,
    startsAt: PAST,
    endsAt: FUTURE,
    _count: { redemptions: 0 },
    ...overrides,
  };
}

function subscriptionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SUBSCRIPTION_ID,
    currentPeriodEnd: DUE,
    status: 'active',
    cancelAtPeriodEnd: false,
    currency: 'COP',
    periodicity: 'monthly',
    planId: 'basic',
    pendingPlanId: null,
    pendingPlanEffectiveAt: null,
    ...overrides,
  };
}

function dto(overrides: Record<string, unknown> = {}) {
  return {
    code: 'save10',
    planId: 'basic',
    percent: 10,
    maxUses: 10,
    minimumPaid: 0,
    recoveredOnly: false,
    startsAt: PAST.toISOString(),
    endsAt: FUTURE.toISOString(),
    ...overrides,
  };
}

interface Options {
  master?: { id: string } | null;
  campaign?: Record<string, unknown> | null;
  subscription?: Record<string, unknown> | null;
  used?: Record<string, unknown> | null;
  created?: { id: string } | Error;
  campaigns?: Array<Record<string, unknown>>;
  offerSubscription?: Record<string, unknown> | null;
  reserved?: { id: string } | null;
  period?: { id: string } | null;
  paidCount?: number;
  pauseEvent?: { id: string } | null;
}

function build(options: Options = {}) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: CAMPAIGN_ID }]),
    billingCampaign: {
      findUnique: jest.fn().mockResolvedValue(
        options.campaign === undefined ? campaignRow() : options.campaign,
      ),
    },
    subscription: {
      findUnique: jest.fn().mockResolvedValue(
        options.subscription === undefined ? subscriptionRow() : options.subscription,
      ),
    },
    billingRedemption: {
      findFirst: jest.fn().mockResolvedValue(options.used ?? null),
      create: jest.fn().mockResolvedValue({}),
    },
    subscriptionPeriod: {
      findFirst: jest.fn().mockResolvedValue(options.period ?? null),
      count: jest.fn().mockResolvedValue(options.paidCount ?? 0),
    },
    subscriptionEvent: {
      findFirst: jest.fn().mockResolvedValue(options.pauseEvent ?? null),
      create: jest.fn().mockResolvedValue({}),
    },
  };
  const create = jest
    .fn()
    .mockImplementation(async () => {
      if (options.created instanceof Error) throw options.created;
      return options.created ?? { id: CAMPAIGN_ID };
    });
  const prisma = {
    user: {
      findFirst: jest.fn().mockResolvedValue(
        options.master === undefined ? { id: ACTOR_ID } : options.master,
      ),
    },
    billingCampaign: {
      findMany: jest.fn().mockResolvedValue(options.campaigns ?? []),
      create,
    },
    subscription: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.offerSubscription === undefined ? null : options.offerSubscription,
        ),
    },
    billingRedemption: {
      findUnique: jest.fn().mockResolvedValue(options.reserved ?? null),
    },
    $transaction: jest.fn(async (callback: (client: unknown) => unknown) => callback(tx)),
  };
  const service = new BillingCampaignsService(prisma as unknown as PrismaService);
  return { service, prisma, tx };
}

const CONFLICT = { status: 409, code: 'COUPON_UNAVAILABLE' };

describe('BillingCampaignsService — gestión del Maestro', () => {
  // `create()` compara la vigencia con el reloj real: se fija en `NOW` para que
  // las fechas del DTO sigan siendo futuras sin depender de la fecha de quien
  // ejecuta la suite. Las pruebas de reserva usan `Date.now()` y no se tocan.
  beforeAll(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  it('solo el Maestro lista y crea campañas', async () => {
    await expect(build({ master: null }).service.list(ACTOR_ID)).rejects.toMatchObject({
      status: 403,
      code: 'MASTER_REQUIRED',
    });
    await expect(
      build({ master: null }).service.create(ACTOR_ID, dto() as never),
    ).rejects.toMatchObject({ status: 403, code: 'MASTER_REQUIRED' });

    const { service, prisma } = build({ campaigns: [campaignRow()] });
    await expect(service.list(ACTOR_ID)).resolves.toEqual([campaignRow()]);
    expect(prisma.billingCampaign.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { createdAt: 'desc' }, take: 100 }),
    );
  });

  it('rechaza campañas con fechas invertidas, vencidas o publicación sin recuperación', async () => {
    const invalid = [
      dto({ showOnRecovery: true, recoveredOnly: false }),
      dto({ startsAt: FUTURE.toISOString(), endsAt: PAST.toISOString() }),
      dto({ startsAt: PAST.toISOString(), endsAt: PAST.toISOString() }),
      dto({ startsAt: PAST.toISOString(), endsAt: new Date(Date.now() - 86_400_000).toISOString() }),
    ];
    for (const payload of invalid) {
      await expect(build().service.create(ACTOR_ID, payload as never)).rejects.toMatchObject(
        CONFLICT,
      );
    }
  });

  it('crea la campaña en mayúsculas con sus opcionales por defecto y explícitos', async () => {
    const defaults = build();
    await expect(defaults.service.create(ACTOR_ID, dto() as never)).resolves.toEqual({
      id: CAMPAIGN_ID,
    });
    expect(defaults.prisma.billingCampaign.create).toHaveBeenCalledWith({
      data: {
        code: 'SAVE10',
        startsAt: PAST,
        endsAt: FUTURE,
        planId: 'basic',
        percent: 10,
        maxUses: 10,
        minimumPaid: 0,
        recoveredOnly: false,
        periodicity: null,
        showOnRecovery: false,
        createdBy: ACTOR_ID,
      },
      select: { id: true },
    });

    const explicit = build();
    await explicit.service.create(
      ACTOR_ID,
      dto({ recoveredOnly: true, showOnRecovery: true, periodicity: 'yearly' }) as never,
    );
    expect(explicit.prisma.billingCampaign.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        recoveredOnly: true,
        showOnRecovery: true,
        periodicity: 'yearly',
      }),
      select: { id: true },
    });
  });

  it('traduce el código repetido a cupón no disponible y propaga el resto', async () => {
    const duplicate = new Prisma.PrismaClientKnownRequestError('SAVE10 repetido', {
      code: 'P2002',
      clientVersion: '6.19.3',
    });
    await expect(
      build({ created: duplicate }).service.create(ACTOR_ID, dto() as never),
    ).rejects.toMatchObject(CONFLICT);

    const other = new Error('db down');
    await expect(
      build({ created: other }).service.create(ACTOR_ID, dto() as never),
    ).rejects.toBe(other);
  });
});

describe('BillingCampaignsService — ofertas públicas de recuperación', () => {
  const offerSubscription = (overrides: Record<string, unknown> = {}) => ({
    id: SUBSCRIPTION_ID,
    status: 'active',
    planId: 'basic',
    periodicity: 'monthly',
    pendingPlanId: null,
    cancelAtPeriodEnd: false,
    currentPeriodEnd: DUE,
    events: [{ id: 'pause-1' }],
    _count: { periods: 2 },
    ...overrides,
  });

  it('solo publica ofertas a sedes recuperables sin cupón reservado', async () => {
    const none = build({ offerSubscription: null });
    await expect(none.service.offers(VENUE, NOW)).resolves.toEqual([]);
    expect(none.prisma.billingRedemption.findUnique).not.toHaveBeenCalled();

    const ineligible = [
      offerSubscription({ status: 'expired' }),
      offerSubscription({ cancelAtPeriodEnd: true }),
      offerSubscription({ events: [] }),
    ];
    for (const subscription of ineligible) {
      const { service, prisma } = build({ offerSubscription: subscription });
      await expect(service.offers(VENUE, NOW)).resolves.toEqual([]);
      expect(prisma.billingCampaign.findMany).not.toHaveBeenCalled();
    }

    const reserved = build({ offerSubscription: offerSubscription(), reserved: { id: 'r-1' } });
    await expect(reserved.service.offers(VENUE, NOW)).resolves.toEqual([]);
    expect(reserved.prisma.billingRedemption.findUnique).toHaveBeenCalledWith({
      where: { subscriptionId_dueAt: { subscriptionId: SUBSCRIPTION_ID, dueAt: DUE } },
      select: { id: true },
    });

    // Sin período vigente no hay cupón reservado posible.
    const noEnd = build({ offerSubscription: offerSubscription({ currentPeriodEnd: null }) });
    await expect(noEnd.service.offers(VENUE, NOW)).resolves.toEqual([]);
    expect(noEnd.prisma.billingRedemption.findUnique).not.toHaveBeenCalled();
  });

  it('filtra los cupos agotados y publica como máximo cinco ofertas del plan pendiente', async () => {
    const rows = Array.from({ length: 6 }, (_, index) =>
      campaignRow({
        code: `CODE${index}`,
        percent: 10 + index,
        _count: { redemptions: index === 0 ? 10 : index },
      }),
    );
    const { service, prisma } = build({
      offerSubscription: offerSubscription({ pendingPlanId: 'premium' }),
      campaigns: rows,
    });

    const offers = await service.offers(VENUE, NOW);

    expect(offers).toHaveLength(5);
    expect(offers[0]).toEqual({ code: 'CODE1', percent: 11, endsAt: FUTURE });
    expect(offers.some((offer) => offer.code === 'CODE0')).toBe(false);
    expect(prisma.billingCampaign.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          showOnRecovery: true,
          recoveredOnly: true,
          planId: 'premium',
          startsAt: { lte: NOW },
          endsAt: { gt: NOW },
          minimumPaid: { lte: 2 },
        }),
      }),
    );
  });
});

describe('BillingCampaignsService — reserva del cupón por la sede', () => {
  const realNow = Date.now();
  const OPEN_STARTS = new Date(realNow - 60_000);
  const OPEN_ENDS = new Date(realNow + 86_400_000);
  const FUTURE_DUE = new Date(realNow + 30 * 86_400_000);

  const openCampaign = (overrides: Record<string, unknown> = {}) =>
    campaignRow({ startsAt: OPEN_STARTS, endsAt: OPEN_ENDS, ...overrides });
  const openSubscription = (overrides: Record<string, unknown> = {}) =>
    subscriptionRow({ currentPeriodEnd: FUTURE_DUE, ...overrides });

  it('rechaza el cupón si la campaña o la sede no están en condiciones', async () => {
    const cases: Array<Options> = [
      { campaign: null },
      { subscription: null },
      { subscription: openSubscription({ currentPeriodEnd: null }) },
      { subscription: openSubscription({ currentPeriodEnd: new Date(realNow - 60_000) }) },
      { subscription: openSubscription({ status: 'paused' }) },
      { subscription: openSubscription({ cancelAtPeriodEnd: true }) },
      { subscription: openSubscription({ currency: 'USD' }) },
      { campaign: openCampaign({ startsAt: OPEN_ENDS, endsAt: new Date(realNow + 172_800_000) }) },
      { campaign: openCampaign({ startsAt: OPEN_STARTS, endsAt: new Date(realNow - 1000) }) },
    ];
    for (const options of cases) {
      const { service } = build({ campaign: openCampaign(), subscription: openSubscription(), ...options });
      await expect(service.redeem(VENUE, ACTOR_ID, 'save10')).rejects.toMatchObject(CONFLICT);
    }
  });

  it('rechaza una periodicidad o un plan que la campaña no cubre', async () => {
    const wrongPeriodicity = build({
      campaign: openCampaign({ periodicity: 'yearly' }),
      subscription: openSubscription(),
    });
    await expect(
      wrongPeriodicity.service.redeem(VENUE, ACTOR_ID, 'SAVE10'),
    ).rejects.toMatchObject(CONFLICT);

    const wrongPlan = build({
      campaign: openCampaign({ planId: 'premium' }),
      subscription: openSubscription(),
    });
    await expect(wrongPlan.service.redeem(VENUE, ACTOR_ID, 'SAVE10')).rejects.toMatchObject(
      CONFLICT,
    );
  });

  it('devuelve la reserva existente del mismo ciclo y rechaza otra ya usada', async () => {
    const same = build({
      campaign: openCampaign(),
      subscription: openSubscription(),
      used: { campaignId: CAMPAIGN_ID, dueAt: FUTURE_DUE, amountMinor: 44_910n },
    });
    await expect(same.service.redeem(VENUE, ACTOR_ID, 'SAVE10')).resolves.toEqual({
      dueAt: FUTURE_DUE,
      amountMinor: '44910',
    });
    expect(same.tx.billingRedemption.create).not.toHaveBeenCalled();

    for (const used of [
      { campaignId: 'otra-campaña', dueAt: FUTURE_DUE, amountMinor: 1n },
      { campaignId: CAMPAIGN_ID, dueAt: new Date(realNow - 60_000), amountMinor: 1n },
    ]) {
      const other = build({ campaign: openCampaign(), subscription: openSubscription(), used });
      await expect(other.service.redeem(VENUE, ACTOR_ID, 'SAVE10')).rejects.toMatchObject(
        CONFLICT,
      );
    }
  });

  it('rechaza cupos agotados, período ya creado, mínimo de pagos y recuperación sin pausa', async () => {
    const cases: Array<Options> = [
      { campaign: openCampaign({ maxUses: 1, _count: { redemptions: 1 } }) },
      { period: { id: 'period-1' } },
      { paidCount: 0, campaign: openCampaign({ minimumPaid: 1 }) },
      { campaign: openCampaign({ recoveredOnly: true }), pauseEvent: null },
    ];
    for (const options of cases) {
      const { service } = build({
        campaign: openCampaign(),
        subscription: openSubscription(),
        ...options,
      });
      await expect(service.redeem(VENUE, ACTOR_ID, 'SAVE10')).rejects.toMatchObject(CONFLICT);
    }
  });

  it('reserva el cupón una vez por ciclo con el descuento redondeado a la baja', async () => {
    const { service, tx } = build({
      campaign: openCampaign({ planId: 'premium', percent: 10 }),
      subscription: openSubscription({
        pendingPlanId: 'premium',
        pendingPlanEffectiveAt: new Date(FUTURE_DUE.getTime() - 1000),
      }),
      pauseEvent: { id: 'pause-1' },
    });

    const result = await service.redeem(VENUE, ACTOR_ID, 'save10');

    // 99.900 – 10 % = 89.910 (COP entero, redondeo hacia abajo).
    expect(result).toEqual({ dueAt: FUTURE_DUE, amountMinor: '89910' });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.billingRedemption.create).toHaveBeenCalledWith({
      data: {
        subscriptionId: SUBSCRIPTION_ID,
        planId: 'premium',
        campaignId: CAMPAIGN_ID,
        dueAt: FUTURE_DUE,
        amountMinor: 89_910n,
        baseMinor: 99_900n,
      },
    });
    expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: {
        subscriptionId: SUBSCRIPTION_ID,
        actorUserId: ACTOR_ID,
        type: 'coupon_reserved',
        metadata: {
          campaignId: CAMPAIGN_ID,
          planId: 'premium',
          baseMinor: '99900',
          amountMinor: '89910',
          dueAt: FUTURE_DUE.toISOString(),
        },
      },
    });
  });

  it('un cambio de plan programado después del vencimiento no altera el plan del cupón', async () => {
    const { service, tx } = build({
      campaign: openCampaign({ planId: 'basic', percent: 10 }),
      subscription: openSubscription({
        pendingPlanId: 'premium',
        pendingPlanEffectiveAt: new Date(FUTURE_DUE.getTime() + 1000),
      }),
      pauseEvent: { id: 'pause-1' },
    });

    await expect(service.redeem(VENUE, ACTOR_ID, 'SAVE10')).resolves.toEqual({
      dueAt: FUTURE_DUE,
      amountMinor: '44910',
    });
    expect(tx.billingRedemption.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        planId: 'basic',
        amountMinor: 44_910n,
        baseMinor: 49_900n,
      }),
    });
  });
});
