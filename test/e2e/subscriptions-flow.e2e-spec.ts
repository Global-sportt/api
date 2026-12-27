import { Test } from '@nestjs/testing';
import request from 'supertest';
import { TenantGuard } from '@/common/guards/tenant.guard';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { TransferReportsController } from '@/modules/subscriptions/transfer-reports.controller';
import { randomUUID } from 'node:crypto';
import {
  SubscriptionChargeStatus,
  SubscriptionPeriodStatus,
  SubscriptionQuoteStatus,
  SubscriptionStatus,
} from '@prisma/client';
import { AppConfigService } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';
import type { GatewayConfirmation } from '@/modules/card-payments/gateway/davipay.protocol';
import type {
  CreateCheckoutSessionInput,
  PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import { SubscriptionBillingService } from '@/modules/subscriptions/subscriptions-billing.service';
import { SubscriptionConfirmationsService } from '@/modules/subscriptions/subscriptions-confirmations.service';
import { SubscriptionConsentService } from '@/modules/subscriptions/subscriptions-consents.service';
import { SubscriptionLifecycleService } from '@/modules/subscriptions/subscriptions-lifecycle.service';
import { BillingCampaignsService } from '@/modules/subscriptions/billing-campaigns.service';
import { TransferReportsService } from '@/modules/subscriptions/transfer-reports.service';
import { BillingNoticesService } from '@/modules/subscriptions/billing-notices.service';
import { CheckoutValidationService } from '@/modules/subscriptions/checkout-validation.service';
import { BillingAdminService } from '@/modules/subscriptions/billing-admin.service';
import { SubscriptionReconciliationService } from '@/modules/subscriptions/subscription-reconciliation.service';
import { SubscriptionPaymentsService } from '@/modules/subscriptions/subscriptions-payments.service';

/**
 * Flujo de suscripciones contra PostgreSQL real.
 *
 * Las pruebas unitarias usan dobles de Prisma; este suite comprueba lo que solo
 * la base puede decir: el `FOR UPDATE` del webhook, el backfill de
 * `subscription_periods.plan_id`, la unicidad del perÃ­odo y del cargo, y el
 * vencimiento condicional del cron.
 */

jest.setTimeout(120_000);

const CYCLE_START = new Date('2027-01-01T00:00:00.000Z');
const CYCLE_END = new Date('2027-02-01T00:00:00.000Z');
const PRICED_AT = new Date('2027-01-20T00:00:00.000Z');
const QUOTED_MINOR = 19_354n;

interface Fixture {
  establishmentId: string;
  subscriptionId: string;
}

const created: string[] = [];

describe('Suscripciones â€” flujo contra PostgreSQL', () => {
  let prisma: PrismaService;
  let lifecycle: SubscriptionLifecycleService;
  let confirmations: SubscriptionConfirmationsService;
  let billing: SubscriptionBillingService;
  let payments: SubscriptionPaymentsService;
  let consents: SubscriptionConsentService;
  let config: AppConfigService;
  let sessionCount: number;
  let actorId: string;

  const gateway: PaymentGateway = {
    async createCheckoutSession(input: CreateCheckoutSessionInput) {
      sessionCount += 1;
      return {
        sessionId: `sess-${randomUUID()}`,
        checkoutScriptUrl: 'https://checkout.test/checkout.js',
        testMode: true,
        amountMinor: input.amountMinor,
      };
    },
    parseConfirmation: jest.fn(),
    verifyConfirmation: jest.fn(async () => undefined),
  };

  const logger = {
    raw: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  };

  // Reloj real del intento diario: el lote de cada caso trae fechas sintÃ©ticas,
  // asÃ­ que la gracia y el lease se miden contra la hora que el caso declara y
  // no contra el reloj de la mÃ¡quina que ejecuta la suite.
  let clockNow = new Date();
  const runDaily = (now: Date) => {
    clockNow = now;
    return billing.runDailyBilling(now);
  };

  const confirmationOf = (
    overrides: Partial<GatewayConfirmation> = {},
  ): GatewayConfirmation => ({
    reference: 'sub_ref',
    // Referencias Ãºnicas: la base tiene Ã­ndices Ãºnicos sobre ambas columnas.
    providerRef: `ref-${randomUUID()}`,
    providerTransactionId: `tx-${randomUUID()}`,
    status: 'approved',
    rawStatus: 'Aceptada',
    amountMinor: QUOTED_MINOR,
    currency: 'COP',
    test: false,
    ...overrides,
  });

  async function createFixture(overrides: {
    planId?: string;
    status?: SubscriptionStatus;
    currentPeriodStart?: Date | null;
    currentPeriodEnd?: Date | null;
    nextChargeAt?: Date | null;
    cancelAtPeriodEnd?: boolean;
    pendingPlanId?: string | null;
    pendingPlanEffectiveAt?: Date | null;
    autoChargeConsentAt?: Date | null;
    autoChargeRevokedAt?: Date | null;
  } = {}): Promise<Fixture> {
    const establishment = await prisma.establishment.create({
      data: {
        name: `Sede ${randomUUID().slice(0, 8)}`,
        slug: `flow-${randomUUID()}`,
        planId: overrides.planId ?? 'free',
      },
      select: { id: true },
    });
    created.push(establishment.id);

    const subscription = await prisma.subscription.create({
      data: {
        establishmentId: establishment.id,
        planId: overrides.planId === 'free' ? 'basic' : overrides.planId ?? 'basic',
        status: overrides.status ?? SubscriptionStatus.active,
        periodicity: 'monthly',
        priceMinor: 49_900n,
        currency: 'COP',
        currentPeriodStart:
          overrides.currentPeriodStart === undefined
            ? CYCLE_START
            : overrides.currentPeriodStart,
        currentPeriodEnd:
          overrides.currentPeriodEnd === undefined
            ? CYCLE_END
            : overrides.currentPeriodEnd,
        nextChargeAt:
          overrides.nextChargeAt === undefined
            ? CYCLE_END
            : overrides.nextChargeAt,
        autoRenew: true,
        cancelAtPeriodEnd: overrides.cancelAtPeriodEnd ?? false,
        pendingPlanId: overrides.pendingPlanId ?? null,
        pendingPlanEffectiveAt: overrides.pendingPlanEffectiveAt ?? null,
        autoChargeConsentAt:
          overrides.autoChargeConsentAt === undefined
            ? null
            : overrides.autoChargeConsentAt,
        autoChargeRevokedAt: overrides.autoChargeRevokedAt ?? null,
      },
      select: { id: true },
    });

    return { establishmentId: establishment.id, subscriptionId: subscription.id };
  }

  beforeAll(async () => {
    config = new AppConfigService();
    prisma = new PrismaService(config);
    await prisma.$connect();

    // El actor de los eventos es una FK real: un usuario de la base.
    const actor = await prisma.user.create({
      data: { email: `flow-${randomUUID()}@example.test` },
      select: { id: true },
    });
    actorId = actor.id;

    lifecycle = new SubscriptionLifecycleService(prisma, config, gateway);
    confirmations = new SubscriptionConfirmationsService(
      prisma,
      config,
      logger as never,
      gateway,
    );
    billing = new SubscriptionBillingService(
      prisma,
      config,
      logger as never,
      gateway,
      () => clockNow,
    );
    payments = new SubscriptionPaymentsService(prisma, config, gateway);
    consents = new SubscriptionConsentService(prisma, logger as never);
  });

  beforeEach(() => {
    sessionCount = 0;
    (gateway.parseConfirmation as jest.Mock).mockReset();
  });

  afterEach(async () => {
    if (created.length > 0) {
      await prisma.establishment.deleteMany({ where: { id: { in: created } } });
    }
    created.length = 0;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: actorId } });
    await prisma.$disconnect();
  });

  it('cotiza, confirma diez minutos despuÃ©s y aplica el plan solo con el pago', async () => {
    const { establishmentId, subscriptionId } = await createFixture();

    const quote = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      PRICED_AT,
    );
    expect(quote.amountMinor).toBe(QUOTED_MINOR.toString());

    const later = new Date(PRICED_AT.getTime() + 10 * 60 * 1000);
    const checkout = await lifecycle.confirmUpgrade(
      establishmentId,
      actorId,
      quote.id,
      true,
      later,
    );
    expect(checkout.amountMinor).toBe(QUOTED_MINOR.toString());
    expect(checkout.currency).toBe('COP');

    const pending = await prisma.subscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      select: { planId: true, priceMinor: true, pendingPlanId: true },
    });
    // Confirmar la cotizaciÃ³n no mueve ni programa el plan: `pendingPlanId`
    // pertenece a la baja que la sede agende, no al ascenso sin cobrar.
    expect(pending.planId).toBe('basic');
    expect(pending.pendingPlanId).toBeNull();

    (gateway.parseConfirmation as jest.Mock).mockReturnValue(
      confirmationOf({ reference: checkout.reference }),
    );

    const result = await confirmations.handleConfirmation({}, later);
    expect(result).toMatchObject({
      chargeStatus: 'paid',
      appliedPlanId: 'premium',
      alreadyProcessed: false,
    });

    const applied = await prisma.subscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      select: {
        planId: true,
        priceMinor: true,
        status: true,
        nextChargeAt: true,
        pendingPlanId: true,
      },
    });
    expect(applied).toMatchObject({
      planId: 'premium',
      priceMinor: 99_900n,
      status: 'active',
      nextChargeAt: CYCLE_END,
      pendingPlanId: null,
    });

    const establishment = await prisma.establishment.findUniqueOrThrow({
      where: { id: establishmentId },
      select: { planId: true },
    });
    expect(establishment.planId).toBe('premium');

    const replay = await confirmations.handleConfirmation({}, later);
    expect(replay.alreadyProcessed).toBe(true);

    const events = await prisma.subscriptionEvent.count({
      where: { subscriptionId, type: 'upgrade_applied' },
    });
    expect(events).toBe(1);
  });

  it('la cotizaciÃ³n del 17 de diciembre (24.193) vale tambiÃ©n a las 00:10', async () => {
    const start = new Date('2026-12-01T00:00:00.000Z');
    const end = new Date('2027-01-01T00:00:00.000Z');
    const pricedAt = new Date('2026-12-17T00:00:00.000Z');
    const { establishmentId, subscriptionId } = await createFixture({
      currentPeriodStart: start,
      currentPeriodEnd: end,
      nextChargeAt: end,
    });

    const quote = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      pricedAt,
    );
    expect(quote.amountMinor).toBe('24193');

    const checkout = await lifecycle.confirmUpgrade(
      establishmentId,
      actorId,
      quote.id,
      true,
      new Date('2026-12-17T00:10:00.000Z'),
    );
    expect(checkout.amountMinor).toBe('24193');

    const stored = await prisma.subscriptionCharge.findUniqueOrThrow({
      where: { quoteId: quote.id },
      select: { amountMinor: true, status: true, currency: true },
    });
    expect(stored).toMatchObject({
      amountMinor: 24_193n,
      status: SubscriptionChargeStatus.pending,
      currency: 'COP',
    });

    const subscription = await prisma.subscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      select: { planId: true, pendingPlanId: true },
    });
    expect(subscription).toEqual({ planId: 'basic', pendingPlanId: null });
  });

  it('rechaza la cotizaciÃ³n de un ciclo que ya terminÃ³', async () => {
    const { establishmentId } = await createFixture();

    const quote = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      new Date('2027-01-31T23:50:00.000Z'),
    );

    await expect(
      lifecycle.confirmUpgrade(
        establishmentId,
        actorId,
        quote.id,
        true,
        new Date('2027-02-01T00:05:00.000Z'),
      ),
    ).rejects.toMatchObject({ code: 'CYCLE_ALREADY_ENDED' });
    expect(sessionCount).toBe(0);
  });

  it('un ascenso rechazado deja la sede como estaba y no promociona al renovar', async () => {
    const { establishmentId, subscriptionId } = await createFixture({
      planId: 'basic',
    });

    const quote = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      PRICED_AT,
    );
    const checkout = await lifecycle.confirmUpgrade(
      establishmentId,
      actorId,
      quote.id,
      true,
      PRICED_AT,
    );

    (gateway.parseConfirmation as jest.Mock).mockReturnValue(
      confirmationOf({
        reference: checkout.reference,
        status: 'declined',
        rawStatus: 'Rechazada',
      }),
    );

    const result = await confirmations.handleConfirmation({}, PRICED_AT);
    expect(result).toMatchObject({
      chargeStatus: 'declined',
      subscriptionStatus: 'active',
      appliedPlanId: 'basic',
    });

    const subscription = await prisma.subscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      select: {
        status: true,
        planId: true,
        pendingPlanId: true,
        pendingPlanEffectiveAt: true,
        pausedAt: true,
      },
    });
    expect(subscription).toEqual({
      status: 'active',
      planId: 'basic',
      pendingPlanId: null,
      pendingPlanEffectiveAt: null,
      pausedAt: null,
    });

    const establishment = await prisma.establishment.findUniqueOrThrow({
      where: { id: establishmentId },
      select: { planId: true },
    });
    expect(establishment.planId).toBe('basic');

    const storedQuote = await prisma.subscriptionQuote.findUniqueOrThrow({
      where: { id: quote.id },
      select: { status: true },
    });
    expect(storedQuote.status).toBe(SubscriptionQuoteStatus.expired);

    const charge = await prisma.subscriptionCharge.findUniqueOrThrow({
      where: { quoteId: quote.id },
      select: { status: true },
    });
    expect(charge.status).toBe(SubscriptionChargeStatus.declined);
  });

  it('el cron cobra el perÃ­odo con el plan comprado y el pago lo activa', async () => {
    const due = new Date('2027-01-01T00:00:00.000Z');
    const now = new Date('2027-01-02T00:00:00.000Z');
    const { establishmentId, subscriptionId } = await createFixture({
      planId: 'basic',
      currentPeriodStart: new Date('2026-12-01T00:00:00.000Z'),
      currentPeriodEnd: due,
      nextChargeAt: due,
      autoChargeConsentAt: new Date('2026-12-01T00:00:00.000Z'),
    });

    await runDaily(now);

    const period = await prisma.subscriptionPeriod.findUniqueOrThrow({
      where: { subscriptionId_startsAt: { subscriptionId, startsAt: due } },
      select: { id: true, planId: true, amountMinor: true, status: true },
    });
    expect(period).toMatchObject({
      planId: 'basic',
      amountMinor: 49_900n,
      status: SubscriptionPeriodStatus.pending,
    });

    const charge = await prisma.subscriptionCharge.findUniqueOrThrow({
      where: { periodId_attempt: { periodId: period.id, attempt: 1 } },
      select: { reference: true, amountMinor: true, status: true },
    });
    expect(charge).toMatchObject({
      amountMinor: 49_900n,
      status: SubscriptionChargeStatus.pending,
    });

    (gateway.parseConfirmation as jest.Mock).mockReturnValue(
      confirmationOf({
        reference: charge.reference,
        amountMinor: 49_900n,
      }),
    );
    const result = await confirmations.handleConfirmation({}, now);
    expect(result).toMatchObject({ chargeStatus: 'paid', appliedPlanId: 'basic' });

    const renewed = await prisma.subscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      select: {
        status: true,
        currentPeriodStart: true,
        currentPeriodEnd: true,
        nextChargeAt: true,
      },
    });
    expect(renewed).toEqual({
      status: 'active',
      currentPeriodStart: due,
      currentPeriodEnd: CYCLE_END,
      nextChargeAt: CYCLE_END,
    });

    const establishment = await prisma.establishment.findUniqueOrThrow({
      where: { id: establishmentId },
      select: { planId: true },
    });
    expect(establishment.planId).toBe('basic');

    // El cron no vuelve a cobrar el perÃ­odo ya pagado.
    const second = await runDaily(now);
    expect(second.charged).toBe(0);
  });

  it('reintenta rechazos solo cada 24 horas y termina al pagar el mismo perÃ­odo por checkout', async () => {
    const due = new Date('2027-01-01T05:00:00.000Z');
    const { establishmentId, subscriptionId } = await createFixture({
      planId: 'basic', currentPeriodStart: new Date('2026-12-01T05:00:00Z'),
      currentPeriodEnd: due, nextChargeAt: due, autoChargeConsentAt: new Date('2026-12-01T05:00:00Z'),
    });
    let now = due;
    const job = new SubscriptionBillingService(prisma, config, logger as never, gateway, () => now);
    const charges = () => prisma.subscriptionCharge.findMany({ where: { subscriptionId }, orderBy: { attempt: 'asc' } });
    await job.runDailyBilling(now);
    for (const day of [1, 2, 3, 4, 5, 6]) {
      const previous = (await charges())[day - 1];
      (gateway.parseConfirmation as jest.Mock).mockReturnValue(confirmationOf({
        reference: previous.reference, amountMinor: 49_900n, status: 'declined', rawStatus: 'Rechazada',
      }));
      const rejection = await confirmations.handleConfirmation({}, now);
      expect(rejection.subscriptionStatus).toBe('active');
      now = new Date(due.getTime() + day * 86_400_000 - 1);
      await job.runDailyBilling(now);
      expect(await charges()).toHaveLength(day);
      now = new Date(now.getTime() + 1);
      await Promise.all([job.runDailyBilling(now), job.runDailyBilling(now)]);
      expect(await charges()).toHaveLength(day + 1);
    }
    const last = (await charges())[6];
    const manual = await payments.createPaymentSession(establishmentId, actorId, now);
    expect(manual.reference).toBe(last.reference);
    (gateway.parseConfirmation as jest.Mock).mockReturnValue(
      confirmationOf({ reference: last.reference, amountMinor: 49_900n }),
    );
    await confirmations.handleConfirmation({}, now);
    now = new Date(due.getTime() + 168 * 3600000);
    await job.runDailyBilling(now);
    expect(await charges()).toHaveLength(7);
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: subscriptionId } }))
      .toMatchObject({ status: 'active', planId: 'basic', currentPeriodStart: due });
  });

  it('pausa una sola vez con checkout pendiente y recupera el plan al confirmar el pago', async () => {
    const due = new Date('2027-01-01T00:00:00.000Z');
    const limit = new Date('2027-01-08T00:00:00.000Z');
    const { establishmentId, subscriptionId } = await createFixture({
      planId: 'basic', currentPeriodStart: new Date('2026-12-01T00:00:00Z'),
      currentPeriodEnd: due, nextChargeAt: due, autoChargeConsentAt: new Date('2026-12-01T00:00:00Z'),
    });
    await runDaily(due);
    const plan = async () => (await prisma.establishment.findUniqueOrThrow({
      where: { id: establishmentId }, select: { planId: true },
    })).planId;
    await runDaily(new Date(limit.getTime() - 1));
    expect(await plan()).toBe('basic');
    await Promise.all([runDaily(limit), runDaily(limit)]);
    expect(await plan()).toBe('free');
    expect(await prisma.subscriptionEvent.count({
      where: { subscriptionId, type: 'subscription_paused' },
    })).toBe(1);
    const charges = await prisma.subscriptionCharge.findMany({ where: { subscriptionId } });
    expect(charges).toHaveLength(1);
    (gateway.parseConfirmation as jest.Mock).mockReturnValue(
      confirmationOf({ reference: charges[0].reference, amountMinor: 49_900n }),
    );
    await confirmations.handleConfirmation({}, new Date(limit.getTime() + 1));
    expect(await plan()).toBe('basic');
  });

  it('dos pagos manuales comparten una reserva y un pago muy tardÃ­o inicia un ciclo completo', async () => {
    const due = new Date('2027-01-01T00:00:00Z');
    const { establishmentId, subscriptionId } = await createFixture({
      planId: 'basic', currentPeriodStart: new Date('2026-12-01T00:00:00Z'),
      currentPeriodEnd: due, nextChargeAt: due, autoChargeConsentAt: null,
    });
    await runDaily(due);
    await runDaily(new Date('2027-01-08T00:00:00Z'));
    const now = new Date('2027-02-10T03:00:00Z');
    const open = () => payments.createPaymentSession(establishmentId, actorId, now);
    const stale = await prisma.subscription.findUniqueOrThrow({where:{id:subscriptionId}});
    const results = await Promise.allSettled([open(), open()]);
    expect(results.some(result => result.status === 'fulfilled')).toBe(true);
    expect(sessionCount).toBe(1);
    const charges = await prisma.subscriptionCharge.findMany({ where: { subscriptionId } });
    expect(charges).toHaveLength(1);
    for (const result of results) {
      if (result.status === 'fulfilled') expect(result.value.chargeId).toBe(charges[0].id);
      else expect(result.reason).toMatchObject({status:409,code:'SUBSCRIPTION_PAYMENT_IN_PROGRESS'});
    }
    (gateway.parseConfirmation as jest.Mock).mockReturnValue(
      confirmationOf({ reference: charges[0].reference, amountMinor: 49_900n }),
    );
    await confirmations.handleConfirmation({}, now);
    await confirmations.handleConfirmation({}, new Date(now.getTime() + 1000));
    const delayed = Object.create(prisma) as PrismaService;
    Object.defineProperty(delayed,'subscription',{value:{
      findMany: async () => [{...stale,status:'active',currentPeriodEnd:due,nextChargeAt:due}],
    }});
    const delayedJob = new SubscriptionBillingService(delayed,config,logger as never,gateway,() => due);
    expect(await delayedJob.runDailyBilling(due)).toMatchObject({errors:0,skipped:1});
    expect(await prisma.subscriptionPeriod.count({where:{subscriptionId,dueAt:due}})).toBe(1);
    const end = new Date('2027-03-10T03:00:00Z');
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: subscriptionId } }))
      .toMatchObject({ currentPeriodStart: now, currentPeriodEnd: end, nextChargeAt: end, status: 'active' });
    expect(await prisma.subscriptionPeriod.findUniqueOrThrow({ where: { id: charges[0].periodId! } }))
      .toMatchObject({ startsAt: now, endsAt: end, status: 'paid' });
  });

  it('concilia un pendiente sin webhook final solo si coinciden todos los datos', async () => {
    const due = new Date('2027-01-01T00:00:00Z');
    const { subscriptionId } = await createFixture({
      planId: 'basic', currentPeriodStart: new Date('2026-12-01T00:00:00Z'),
      currentPeriodEnd: due, nextChargeAt: due, autoChargeConsentAt: new Date('2026-12-01T00:00:00Z'),
    });
    await runDaily(due);
    const charge = await prisma.subscriptionCharge.findFirstOrThrow({ where: { subscriptionId } });
    const approved = confirmationOf({ reference: charge.reference, amountMinor: charge.amountMinor,
      test: config.davipayConfig!.testMode });
    (gateway.parseConfirmation as jest.Mock).mockReturnValue({ ...approved, status: 'pending', rawStatus: 'Pendiente' });
    await confirmations.handleConfirmation({}, due);
    await expect(payments.createPaymentSession((await prisma.subscription.findUniqueOrThrow({
      where: { id: subscriptionId },
    })).establishmentId, actorId, due)).rejects.toMatchObject({ code: 'SUBSCRIPTION_PAYMENT_IN_PROGRESS' });
    const lookupTransaction = jest.fn().mockResolvedValueOnce({ ...approved, amountMinor: 1n }).mockResolvedValue(approved);
    const job = new SubscriptionReconciliationService(prisma, config, logger as never, { ...gateway, lookupTransaction });
    expect((await job.run(due)).mismatch).toBe(1);
    expect((await job.run(due)).processed).toBe(1);
    expect((await job.run(due)).processed).toBe(0);
    expect(await prisma.subscriptionCharge.findUniqueOrThrow({ where: { id: charge.id } })).toMatchObject({ status: 'paid' });
  });

  it('informa cartera y registra incidencias sin modificar la obligaciÃ³n', async () => {
    const due = new Date('2027-01-01T00:00:00Z');
    const { subscriptionId } = await createFixture({
      planId: 'basic', currentPeriodStart: new Date('2026-12-01T00:00:00Z'),
      currentPeriodEnd: due, nextChargeAt: due, autoChargeConsentAt: new Date('2026-12-01T00:00:00Z'),
    });
    const admin = new BillingAdminService(prisma);
    await runDaily(due);
    const before = await admin.metrics(due);
    expect(before.debt).toBe('49900');
    expect(before.history[0].collected).toBe('0');
    expect(before.trends).toHaveLength(12);
    expect(before.trends[0]).toMatchObject({opening:0,cancelled:0,converted:0});
    await admin.incident(subscriptionId, actorId, 'transfer');
    expect(await admin.metrics(due)).toEqual(before);
    expect((await admin.list(undefined, due)).rows.find(row => row.id === subscriptionId))
      .toMatchObject({ status: 'grace', incident: { metadata: { category: 'transfer' } } });
    const linked = (await admin.list(undefined,due)).rows.find(row=>row.id===subscriptionId)!;
    const contract=await prisma.subscription.findUniqueOrThrow({where:{id:subscriptionId}});
    await expect(payments.createPaymentSession(contract.establishmentId,actorId,due,randomUUID()))
      .rejects.toMatchObject({code:'STALE_PAYMENT_LINK'});
    expect(linked.paymentPeriodId).toBeTruthy();
    await payments.createPaymentSession(contract.establishmentId,actorId,due,linked.paymentPeriodId!);
    expect(sessionCount).toBe(1);
    const attempts = await admin.attempts(subscriptionId);
    expect(attempts.rows[0]).not.toHaveProperty('checkoutSessionId');
    const check=new CheckoutValidationService(prisma);
    const id=attempts.rows[0].id;
    await expect(check.validate(randomUUID(),id)).rejects.toMatchObject({status:409});
    expect(await check.validate(contract.establishmentId,id)).toEqual({chargeId:id,valid:true});
    (gateway.parseConfirmation as jest.Mock).mockReturnValue(
      confirmationOf({ reference: attempts.rows[0].reference, amountMinor: 49_900n }),
    );
    await confirmations.handleConfirmation({}, due);
    await expect(check.validate(contract.establishmentId,id)).rejects.toMatchObject({code:'CHECKOUT_NOT_CURRENT'});
    expect(await admin.metrics(due)).toMatchObject({ debt: '0', mrr: '49900', arr: '598800', arpu: '49900' });
  });

  it('dos procesos de avisos reservan una sola entrega al propietario', async () => {
    const due = new Date('2027-01-01T00:00:00Z');
    const { subscriptionId } = await createFixture({
      planId:'basic', currentPeriodStart:new Date('2026-12-01T00:00:00Z'), currentPeriodEnd:due, nextChargeAt:due,
    });
    const deliverStrict = jest.fn().mockResolvedValue(undefined);
    const client = Object.create(prisma) as PrismaService;
    Object.defineProperty(client,'membership',{value:{findMany:async () => [
      { userId:actorId,user:{email:'owner@example.test'} },
    ]}});
    const job = new BillingNoticesService(client, {env:{SUBSCRIPTIONS_EMAIL_ENABLED:true,
      WEB_APP_URL:'https://test.example'}} as AppConfigService,
      { isConfigured:true,deliverStrict } as never,logger as never);
    const now = new Date(due.getTime()-86400000);
    await Promise.all([job.run(now), job.run(now)]);
    expect(deliverStrict).toHaveBeenCalledTimes(1);
    expect(await prisma.subscriptionEvent.count({where:{subscriptionId,type:'billing_email_sent'}})).toBe(1);
    for(const attempt of [1,2]) {
      await prisma.subscriptionCharge.create({data:{subscriptionId,amountMinor:49900n,currency:'COP',
        attempt,status:'paid',confirmedAt:now,reference:'test_'+randomUUID()}});
    }
    await Promise.all([job.run(now),job.run(now)]);
    expect(deliverStrict).toHaveBeenCalledTimes(3);
    const receipts=deliverStrict.mock.calls.slice(1).map(([mail])=>mail.text);
    expect(new Set(receipts).size).toBe(2);
    expect(receipts.every(text=>text.includes('Referencia test_'))).toBe(true);
  });

  it.each(['antes','despuÃ©s'])('recupera la escritura %s del commit sin abrir otra sesiÃ³n',async phase=>{
    const due=new Date('2027-01-01T00:00:00Z');
    const {subscriptionId,establishmentId}=await createFixture({
      planId:'basic',currentPeriodStart:new Date('2026-12-01T00:00:00Z'),
      currentPeriodEnd:due,nextChargeAt:due,autoChargeConsentAt:null,
    });
    await runDaily(due);
    const client=Object.create(prisma) as PrismaService;
    let fault=true;
    Object.defineProperty(client,'$transaction',{value:async(callback:Parameters<PrismaService['$transaction']>[0])=>{
      const fail=fault && sessionCount===1;
      if(fail)fault=false;
      const error=Object.assign(new Error('connection reset'),{code:'P1017'});
      if(fail && phase==='antes')throw error;
      const result=await prisma.$transaction(callback);
      if(fail)throw error;
      return result;
    }});
    const flow=new SubscriptionPaymentsService(client,config,gateway);
    const first=await flow.createPaymentSession(establishmentId,actorId,due);
    const second=await payments.createPaymentSession(establishmentId,actorId,due);
    expect(fault).toBe(false);
    expect(first.checkout.sessionId).toBe(second.checkout.sessionId);
    expect(sessionCount).toBe(1);
    expect(await prisma.subscriptionEvent.count({where:{subscriptionId,type:'payment_session_created'}})).toBe(1);
  });

  it.each(['manual', 'diario'])('detiene el intento %s si llega una transferencia tras leer el perÃ­odo', async kind => {
    const {subscriptionId,establishmentId} = await createFixture();
    await runDaily(CYCLE_END);
    const period = await prisma.subscriptionPeriod.findFirstOrThrow({where:{subscriptionId}});
    await prisma.subscription.update({where:{id:subscriptionId},data:{autoChargeConsentAt:CYCLE_START}});
    const delayed = Object.create(prisma) as PrismaService;
    let inserted = false;
    Object.defineProperty(delayed,'$transaction',{value:async (callback:Parameters<PrismaService['$transaction']>[0])=>{
      if(!inserted) {
        inserted = true;
        await prisma.subscriptionTransferReport.create({data:{
          periodId:period.id, amountMinor:period.amountMinor, currency:'COP',bankReference:'TRX100',
        }});
      }
      return prisma.$transaction(callback);
    }});
    if(kind==='manual') {
      const flow = new SubscriptionPaymentsService(delayed,config,gateway);
      await expect(flow.createPaymentSession(establishmentId,actorId,CYCLE_END))
        .rejects.toMatchObject({code:'SUBSCRIPTION_PAYMENT_IN_PROGRESS'});
    } else {
      const job = new SubscriptionBillingService(delayed,config,logger as never,gateway,() => CYCLE_END);
      expect(await job.runDailyBilling(CYCLE_END)).toMatchObject({skipped:1,errors:0});
    }
    expect(inserted).toBe(true);
    expect(sessionCount).toBe(0);
    expect(await prisma.subscriptionCharge.count({where:{subscriptionId}})).toBe(0);
  });

  it.each(['manual', 'diario'])('el intento %s usa otra referencia tras un rechazo confirmado sin sesiÃ³n', async kind => {
    const {subscriptionId,establishmentId} = await createFixture({autoChargeConsentAt:CYCLE_START});
    let now = CYCLE_END;
    const job = new SubscriptionBillingService(prisma,config,logger as never,gateway,()=>now);
    await job.runDailyBilling(now);
    const first = await prisma.subscriptionCharge.findFirstOrThrow({where:{subscriptionId}});
    await prisma.subscriptionCharge.update({where:{id:first.id},data:{
      checkoutSessionId:null,providerTransactionId:randomUUID(),status:'failed',updatedAt:now,
    }});
    now = new Date(now.getTime()+86400000);
    if(kind==='manual') await payments.createPaymentSession(establishmentId,actorId,now);
    else await job.runDailyBilling(now);
    const rows = await prisma.subscriptionCharge.findMany({where:{subscriptionId},orderBy:{attempt:'asc'}});
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({id:first.id,status:'failed',checkoutSessionId:null});
    expect(rows[1].reference).not.toBe(first.reference);
    expect(rows[1].checkoutSessionId).toBeTruthy();
  });

  it('un intento rechazado no oculta una sesiÃ³n anterior pendiente',async()=>{
    const due=new Date('2027-01-01T00:00:00Z');
    const {subscriptionId,establishmentId}=await createFixture({
      planId:'basic',currentPeriodStart:new Date('2026-12-01T00:00:00Z'),
      currentPeriodEnd:due,nextChargeAt:due,autoChargeConsentAt:new Date('2026-12-01T00:00:00Z'),
    });
    let now=due;
    const job=new SubscriptionBillingService(prisma,config,logger as never,gateway,()=>now);
    await job.runDailyBilling(now);
    const first=await prisma.subscriptionCharge.findFirstOrThrow({where:{subscriptionId}});
    await prisma.subscriptionCharge.create({data:{subscriptionId,periodId:first.periodId,attempt:2,
      reference:randomUUID(),amountMinor:first.amountMinor,currency:first.currency,status:'declined',
      checkoutSessionId:'old-declined',updatedAt:due}});
    now=new Date(due.getTime()+86400000);
    await job.runDailyBilling(now);
    await expect(payments.createPaymentSession(establishmentId,actorId,now))
      .rejects.toMatchObject({code:'SUBSCRIPTION_PAYMENT_IN_PROGRESS'});
    expect(sessionCount).toBe(1);
    expect(await prisma.subscriptionCharge.count({where:{subscriptionId}})).toBe(2);
  });

  it('el lÃ­mite cero evita nuevos intentos automÃ¡ticos sin impedir el pago manual', async () => {
    let now = new Date('2027-01-01T00:00:00Z');
    const {subscriptionId, establishmentId}=await createFixture({
      planId:'basic', currentPeriodStart:new Date('2026-12-01T00:00:00Z'), currentPeriodEnd:now,
      nextChargeAt:now, autoChargeConsentAt:new Date('2026-12-01T00:00:00Z'),
    });
    const limited = Object.create(config) as AppConfigService;
    Object.defineProperty(limited,'env',{value:{...config.env,SUBSCRIPTIONS_MAX_RETRIES:0}});
    const job = new SubscriptionBillingService(prisma,limited,logger as never,gateway,()=>now);
    await job.runDailyBilling(now);
    const attempted = await prisma.subscriptionCharge.findFirstOrThrow({where:{subscriptionId}});
    (gateway.parseConfirmation as jest.Mock).mockReturnValue(confirmationOf({
      reference:attempted.reference, amountMinor:attempted.amountMinor, status:'declined',rawStatus:'Rechazada',
    }));
    await confirmations.handleConfirmation({},now);
    now = new Date(now.getTime()+86400000);
    await job.runDailyBilling(now);
    expect(sessionCount).toBe(1);
    await payments.createPaymentSession(establishmentId,actorId,now);
    expect(sessionCount).toBe(2);
  });

  it('el Maestro valida una transferencia una sola vez y un pago PSE concurrente no extiende dos ciclos', async () => {
    const due=new Date('2027-01-01T00:00:00Z');
    const {subscriptionId,establishmentId}=await createFixture({
      planId:'basic', currentPeriodStart:new Date('2026-12-01T00:00:00Z'),
      currentPeriodEnd:due,nextChargeAt:due,autoChargeConsentAt:new Date('2026-12-01T00:00:00Z'),
    });
    const now=new Date('2027-01-08T00:00:00Z');
    await runDaily(due);
    await runDaily(now);
    const charge=await prisma.subscriptionCharge.findFirstOrThrow({where:{subscriptionId}});
    const p=charge.periodId!;
    const deliverStrict=jest.fn().mockResolvedValue(undefined);
    const reports=new TransferReportsService(prisma,{isConfigured:true,deliverStrict} as never,config,logger as never);
    await expect(reports.report(randomUUID(),actorId,p,'ABC123')).rejects.toMatchObject({status:404});
    const module = await Test.createTestingModule({
      controllers: [TransferReportsController],
      providers: [{provide:TransferReportsService,useValue:reports}],
    }).overrideGuard(TenantGuard).useValue(new TenantGuard(prisma,
      {resolve:async()=>({isPlatformAdmin:false})} as never,logger as never))
      .overrideGuard(AuthorizationGuard).useValue({canActivate:()=>true}).compile();
    const app=module.createNestApplication();
    app.use((req:{principal:unknown},_res:unknown,next:()=>void)=>{req.principal={userId:actorId};next();});
    try {
      await app.init();
      await request(app.getHttpServer()).post('/establishments/'+establishmentId+'/subscription/transfers')
        .send({periodId:p,reference:'ABC123'}).expect(403).expect(({body})=>expect(body.code).toBe('TENANT_FORBIDDEN'));
      expect(await prisma.subscriptionTransferReport.count({where:{periodId:p}})).toBe(0);
    } finally { await app.close(); }
    await expect(reports.pending(actorId)).rejects.toMatchObject({status:403});
    const user=await prisma.user.create({data:{email:randomUUID()+'@example.test',emailVerifiedAt:now}});
    const existing=await prisma.securityGroup.findFirst({where:{systemKey:'global:platform-admin'}});
    const group=existing??await prisma.securityGroup.create({data:{name:'Test',slug:'test-'+randomUUID(),
      scope:'global',systemKey:'global:platform-admin',isSystem:true}});
    const perm=await prisma.permission.findUnique({where:{code:'plan:manage'}});
    const permission=perm??await prisma.permission.create({data:{
      code:'plan:manage',resource:'plan',action:'manage',allowedScopes:['platform'],
    }});
    const key={groupId:group.id,permissionId:permission.id};
    const grant=await prisma.securityGroupPermission.findUnique({where:{groupId_permissionId:key}});
    try {
      if(!grant)await prisma.securityGroupPermission.create({data:{...key,scope:'platform'}});
      await prisma.userGlobalGroup.create({data:{userId:user.id,groupId:group.id}});
      const send=()=>reports.report(establishmentId,actorId,p,'TRF002');
      const first=await reports.report(establishmentId,actorId,p,'TRF001');
      await expect(reports.decide(actorId,first.id,true)).rejects.toMatchObject({status:403});
      await reports.decide(user.id,first.id,false,now);
      const lookupTransaction=jest.fn().mockResolvedValue(confirmationOf({
        reference:'other_invoice',providerRef:'wrong',amountMinor:charge.amountMinor,test:config.davipayConfig!.testMode,
      }));
      const verifier=new SubscriptionReconciliationService(prisma,config,logger as never,{...gateway,lookupTransaction});
      await expect(verifier.checkMissing(charge.id,actorId,'wrong',now)).rejects.toMatchObject({status:403});
      expect(await verifier.checkMissing(charge.id,user.id,'wrong',now)).toEqual({result:'mismatch'});
      const [a,b]=await Promise.all([send(),send()]);
      expect(a.id).toBe(b.id);
      await expect(payments.createPaymentSession(establishmentId,actorId,now))
        .rejects.toMatchObject({code:'SUBSCRIPTION_PAYMENT_IN_PROGRESS'});
      expect(deliverStrict.mock.calls.filter(([msg])=>msg.to===user.email)).toHaveLength(2);
      expect((await reports.pending(user.id)).some(row=>row.id===a.id)).toBe(true);
      expect((await prisma.subscription.findUniqueOrThrow({where:{id:subscriptionId}})).status).toBe('paused');
      await Promise.all([reports.decide(user.id,a.id,true,now),reports.decide(user.id,a.id,true,now)]);
      expect(await prisma.subscriptionCharge.count({where:{subscriptionId,status:'paid'}})).toBe(1);
      const paid=await prisma.subscriptionCharge.findFirstOrThrow({where:{subscriptionId,status:'paid'}});
      const ledger=new BillingAdminService(prisma);
      await expect(ledger.recordFee(paid.id,actorId,'1000',null)).rejects.toMatchObject({status:403});
      await expect(ledger.recordFee(paid.id,user.id,'50000',null)).rejects.toMatchObject({status:409});
      expect((await ledger.metrics(now)).settlement.missing).toBe(1);
      await ledger.recordFee(paid.id,user.id,'1000',null);
      await ledger.recordFee(paid.id,user.id,'1000',null);
      await expect(ledger.recordFee(paid.id,user.id,'2000',null)).rejects.toMatchObject({status:409});
      expect((await ledger.metrics(now)).settlement).toEqual({gross:'49900',fees:'1000',net:'48900',missing:0});
      expect(await prisma.subscriptionEvent.count({where:{subscriptionId,type:'statement_fee_recorded'}})).toBe(1);
      expect((await ledger.metrics(now)).debt).toBe('0');
      (gateway.parseConfirmation as jest.Mock).mockReturnValue(confirmationOf({reference:charge.reference,amountMinor:charge.amountMinor}));
      await confirmations.handleConfirmation({},now);
      expect((await prisma.subscriptionCharge.findUniqueOrThrow({where:{id:charge.id}})).status).toBe('paid_unmatched');
      await expect(ledger.reportCharge(charge.id,actorId,'refund')).rejects.toMatchObject({status:403});
      const reviews=await Promise.all([1,2].map(()=>ledger.reportCharge(charge.id,user.id,'duplicate')));
      expect(reviews[0].id).toBe(reviews[1].id);
      await ledger.reportCharge(charge.id,user.id,'refund');
      const history=await ledger.attempts(subscriptionId);
      expect(history.rows.find(row=>row.id===charge.id)?.reviews.sort()).toEqual(['duplicate','refund']);
      expect((await ledger.metrics(now)).debt).toBe('0');
      expect((await prisma.subscriptionCharge.findUniqueOrThrow({where:{id:charge.id}})).status).toBe('paid_unmatched');
      expect(await prisma.subscription.findUniqueOrThrow({where:{id:subscriptionId}}))
        .toMatchObject({status:'active',currentPeriodEnd:new Date('2027-02-01T00:00:00Z')});
      const missing=await createFixture({planId:'basic',currentPeriodStart:new Date('2026-12-01T00:00:00Z'),
        currentPeriodEnd:due,nextChargeAt:due,autoChargeConsentAt:new Date('2026-12-01T00:00:00Z')});
      await runDaily(due);
      const orphan=await prisma.subscriptionCharge.findFirstOrThrow({where:{subscriptionId:missing.subscriptionId}});
      const recovered=confirmationOf({reference:orphan.reference,providerRef:'ref-recovered',
        amountMinor:orphan.amountMinor,test:config.davipayConfig!.testMode});
      lookupTransaction.mockResolvedValueOnce({...recovered,status:'pending'}).mockResolvedValueOnce(recovered);
      expect(await verifier.checkMissing(orphan.id,user.id,'ref-recovered',due)).toEqual({result:'pending'});
      expect(await verifier.checkMissing(orphan.id,user.id,'ref-recovered',due)).toEqual({result:'processed'});
      await expect(verifier.checkMissing(orphan.id,user.id,'ref-recovered',due)).rejects.toMatchObject({status:409});
      expect(await prisma.subscriptionCharge.count({where:{subscriptionId:missing.subscriptionId,status:'paid'}})).toBe(1);
    } finally {
      await prisma.user.delete({where:{id:user.id}});
      if(!grant)await prisma.securityGroupPermission.deleteMany({where:key});
      if(!perm)await prisma.permission.delete({where:{id:permission.id}});
      if(!existing)await prisma.securityGroup.delete({where:{id:group.id}});
    }
  });

  it('solo muestra promociones pÃºblicas de recuperaciÃ³n y valida el plazo al reservar',async()=>{
    const due=new Date(Date.now()+86400000);
    const {subscriptionId,establishmentId}=await createFixture({planId:'basic',
      currentPeriodStart:new Date(),currentPeriodEnd:due,nextChargeAt:due});
    const service=new BillingCampaignsService(prisma);
    const code=randomUUID().replace(/-/g,'').toUpperCase();
    const common={createdBy:actorId,planId:'basic',percent:10,maxUses:1,minimumPaid:0,
      recoveredOnly:true,startsAt:new Date(Date.now()-1000),endsAt:due};
    const privateCode=randomUUID().replace(/-/g,'').toUpperCase();
    await prisma.billingCampaign.createMany({data:[{...common,code,periodicity:'yearly',showOnRecovery:true},
      {...common,code:privateCode}]});
    try {
      expect(await service.offers(establishmentId)).toEqual([]);
      await prisma.subscriptionEvent.create({data:{subscriptionId,type:'subscription_paused'}});
      await expect(service.redeem(establishmentId,actorId,code)).rejects.toMatchObject({status:409});
      await prisma.subscription.update({where:{id:subscriptionId},data:{periodicity:'yearly',status:'paused'}});
      expect(await service.offers(establishmentId)).toEqual([{code,percent:10,endsAt:due}]);
      await expect(service.redeem(establishmentId,actorId,code)).rejects.toMatchObject({status:409});
      await prisma.subscription.update({where:{id:subscriptionId},data:{status:'active'}});
      expect((await service.redeem(establishmentId,actorId,code)).amountMinor).toBe('431136');
      const future=await prisma.billingCampaign.update({where:{code:privateCode},data:{showOnRecovery:true}});
      await prisma.billingRedemption.create({data:{
        campaignId:future.id,subscriptionId,dueAt:new Date(due.getTime()+365*86400000),
        planId:'basic',baseMinor:479040n,amountMinor:400000n,
      }});
      await runDaily(due);
      expect(await prisma.subscriptionPeriod.findFirst({where:{subscriptionId,dueAt:due}}))
        .toMatchObject({amountMinor:431136n});
      expect(await service.offers(establishmentId)).toEqual([]);
    } finally {
      await prisma.billingRedemption.deleteMany({where:{subscriptionId}});
      await prisma.billingCampaign.deleteMany({where:{code:{in:[code,privateCode]}}});
    }
  });

  it('un Ãºnico cupÃ³n concurrente descuenta solo el nuevo perÃ­odo del ganador', async () => {
    const due=new Date(Date.now()+86400000);
    const fixture=()=>createFixture({planId:'basic',currentPeriodStart:new Date(),currentPeriodEnd:due,nextChargeAt:due});
    const venues=await Promise.all([fixture(),fixture()]);
    const coupons=new BillingCampaignsService(prisma);
    await expect(coupons.list(actorId)).rejects.toMatchObject({status:403});
    const code=randomUUID().replace(/-/g,'').toUpperCase();
    const campaign=await prisma.billingCampaign.create({data:{createdBy:actorId,code,planId:'basic',
      percent:10,maxUses:1,minimumPaid:0,recoveredOnly:false,startsAt:new Date(Date.now()-10000),endsAt:due}});
    try {
      const results=await Promise.allSettled(venues.map(v=>coupons.redeem(v.establishmentId,actorId,code)));
      expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
      const winner=venues[results.findIndex(r=>r.status==='fulfilled')];
      expect((await coupons.redeem(winner.establishmentId,actorId,code)).amountMinor).toBe('44910');
      await runDaily(due);
      const amounts=await prisma.subscriptionPeriod.findMany({where:{subscriptionId:{in:venues.map(v=>v.subscriptionId)}},
        orderBy:{amountMinor:'asc'},select:{amountMinor:true}});
      expect(amounts).toEqual([{amountMinor:44910n},{amountMinor:49900n}]);
      const checkout=await payments.createPaymentSession(winner.establishmentId,actorId,due);
      (gateway.parseConfirmation as jest.Mock).mockReturnValue(confirmationOf({reference:checkout.reference,amountMinor:44910n}));
      expect((await confirmations.handleConfirmation({},due)).chargeStatus).toBe('paid');
      const current=await lifecycle.getCurrent(winner.establishmentId);
      expect(current.periods[0]).toMatchObject({status:'paid',amountMinor:'44910'});
      expect(current.couponAmountMinor).toBeUndefined();
    } finally {
      await prisma.billingRedemption.deleteMany({where:{campaignId:campaign.id}});
      await prisma.billingCampaign.delete({where:{id:campaign.id}});
    }
  });

  it('bloquea el descenso de pago con exceso de espacios y permite cancelar en gracia', async () => {
    const due=new Date('2027-01-01T00:00:00Z');
    const {establishmentId,subscriptionId}=await createFixture({
      planId:'premium',currentPeriodStart:new Date('2026-12-01T00:00:00Z'),currentPeriodEnd:due,nextChargeAt:due,
      autoChargeConsentAt:new Date('2026-12-01T00:00:00Z'),
    });
    await prisma.space.createMany({data:[1,2,3,4].map(n=>({establishmentId,name:'Espacio '+n,slug:'espacio-'+n}))});
    await expect(lifecycle.scheduleDowngrade(establishmentId,actorId,'basic',new Date(due.getTime()-1)))
      .rejects.toMatchObject({code:'PLAN_LIMIT_EXCEEDED'});
    await runDaily(due);
    const charge=await prisma.subscriptionCharge.findFirstOrThrow({where:{subscriptionId}});
    const view=await lifecycle.scheduleDowngrade(establishmentId,actorId,'free',due);
    expect(view.status).toBe('expired');
    expect(view.periods[0].status).toBe('skipped');
    expect(await prisma.space.count({where:{establishmentId}})).toBe(4);
    (gateway.parseConfirmation as jest.Mock).mockReturnValue(confirmationOf({reference:charge.reference,amountMinor:charge.amountMinor}));
    expect((await confirmations.handleConfirmation({},due)).chargeStatus).toBe('paid_unmatched');
    expect((await lifecycle.getCurrent(establishmentId)).effectivePlanId).toBe('free');
  });

  it('al vencer cancela una sola vez, con evento y vuelta a Free', async () => {
    const due = new Date('2027-01-01T00:00:00.000Z');
    const now = new Date('2027-01-02T00:00:00.000Z');
    const { establishmentId, subscriptionId } = await createFixture({
      planId: 'basic',
      currentPeriodEnd: due,
      nextChargeAt: due,
      cancelAtPeriodEnd: true,
      pendingPlanId: 'free',
      pendingPlanEffectiveAt: due,
    });

    const first = await runDaily(now);
    expect(first.expired).toBeGreaterThanOrEqual(1);

    const subscription = await prisma.subscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      select: {
        status: true,
        nextChargeAt: true,
        pendingPlanId: true,
        autoRenew: true,
      },
    });
    expect(subscription).toEqual({
      status: 'expired',
      nextChargeAt: null,
      pendingPlanId: null,
      autoRenew: false,
    });

    const establishment = await prisma.establishment.findUniqueOrThrow({
      where: { id: establishmentId },
      select: { planId: true },
    });
    expect(establishment.planId).toBe('free');

    // Segunda pasada: la fila ya no estÃ¡ vencida y el evento sigue siendo uno.
    await runDaily(new Date('2027-01-03T00:00:00.000Z'));
    const events = await prisma.subscriptionEvent.count({
      where: { subscriptionId, type: 'subscription_expired' },
    });
    expect(events).toBe(1);
  });

  it('el cron atraviesa cien vencidas bloqueadas y llega a la siguiente', async () => {
    const due = new Date('2027-01-01T00:00:00.000Z');
    const now = new Date('2027-01-01T06:00:00.000Z');

    // Cien sedes que esperan una acciÃ³n externa (sin consentimiento) y se
    // quedan con su `next_charge_at`: sin cursor, la pÃ¡gina se repite y la
    // siguiente nunca se cobra.
    const blocked = await Promise.all(
      Array.from({ length: 100 }, () =>
        createFixture({
          currentPeriodEnd: due,
          nextChargeAt: due,
          autoChargeConsentAt: null,
        }),
      ),
    );
    expect(blocked).toHaveLength(100);

    const target = await createFixture({
      planId: 'basic',
      currentPeriodStart: new Date('2026-12-01T00:00:00.000Z'),
      currentPeriodEnd: due,
      nextChargeAt: new Date(due.getTime() + 1),
      autoChargeConsentAt: new Date('2026-12-01T00:00:00.000Z'),
    });

    await runDaily(now);

    const period = await prisma.subscriptionPeriod.findUnique({
      where: { subscriptionId_startsAt: { subscriptionId: target.subscriptionId, startsAt: due } },
      select: { id: true, planId: true, status: true },
    });
    expect(period).toMatchObject({
      planId: 'basic',
      status: SubscriptionPeriodStatus.pending,
    });

    const charge = await prisma.subscriptionCharge.findUnique({
      where: { periodId_attempt: { periodId: period!.id, attempt: 1 } },
      select: { amountMinor: true, status: true },
    });
    expect(charge).toMatchObject({
      amountMinor: 49_900n,
      status: SubscriptionChargeStatus.pending,
    });
  });

  it('si la fila que cierra la pÃ¡gina vence, el cron no salta la siguiente', async () => {
    const due = new Date('2026-11-01T00:00:00.000Z');
    const now = new Date('2026-11-01T06:00:00.000Z');

    // 99 sedes bloqueadas y, cerrando la primera pÃ¡gina, la sede que el propio
    // job expira (`next_charge_at` pasa a NULL). Con el `cursor` de Prisma la
    // segunda pÃ¡gina se resolverÃ­a contra NULL y la sede siguiente â€”la Ãºnica
    // cobrableâ€” no se facturarÃ­a nunca.
    const blocked = await Promise.all(
      Array.from({ length: 99 }, () =>
        createFixture({
          currentPeriodStart: new Date('2026-10-01T00:00:00.000Z'),
          currentPeriodEnd: due,
          nextChargeAt: due,
          autoChargeConsentAt: null,
        }),
      ),
    );
    expect(blocked).toHaveLength(99);

    const expiringAt = new Date(due.getTime() + 1_000);
    await createFixture({
      planId: 'basic',
      currentPeriodStart: new Date('2026-10-01T00:00:00.000Z'),
      currentPeriodEnd: expiringAt,
      nextChargeAt: expiringAt,
      cancelAtPeriodEnd: true,
    });

    const targetAt = new Date(due.getTime() + 2_000);
    const target = await createFixture({
      planId: 'basic',
      currentPeriodStart: new Date('2026-10-01T00:00:00.000Z'),
      currentPeriodEnd: targetAt,
      nextChargeAt: targetAt,
      autoChargeConsentAt: new Date('2026-10-01T00:00:00.000Z'),
    });

    const summary = await runDaily(now);

    expect(summary).toMatchObject({ charged: 1, expired: 1 });

    const period = await prisma.subscriptionPeriod.findUnique({
      where: {
        subscriptionId_startsAt: {
          subscriptionId: target.subscriptionId,
          startsAt: targetAt,
        },
      },
      select: { id: true, amountMinor: true },
    });
    expect(period).toMatchObject({ amountMinor: 49_900n });

    const charge = await prisma.subscriptionCharge.findFirst({
      where: { periodId: period!.id, attempt: 1 },
      select: { amountMinor: true, status: true },
    });
    expect(charge).toMatchObject({
      amountMinor: 49_900n,
      status: SubscriptionChargeStatus.pending,
    });
  });

  it('cobra exactamente una vez con dos ejecuciones simultÃ¡neas del cron', async () => {
    const due = new Date('2027-01-01T00:00:00.000Z');
    const now = new Date('2027-01-01T00:10:00.000Z');
    const { subscriptionId } = await createFixture({
      planId: 'basic',
      currentPeriodStart: new Date('2026-12-01T00:00:00.000Z'),
      currentPeriodEnd: due,
      nextChargeAt: due,
      autoChargeConsentAt: new Date('2026-12-01T00:00:00.000Z'),
    });

    // Dos crons solapados: el perÃ­odo es Ãºnico por fecha de inicio y el cargo
    // Ãºnico por (periodo, intento), asÃ­ que solo uno inserta.
    const summaries = await Promise.all([
      runDaily(now),
      runDaily(now),
    ]);

    const period = await prisma.subscriptionPeriod.findUniqueOrThrow({
      where: { subscriptionId_startsAt: { subscriptionId, startsAt: due } },
      select: { id: true },
    });
    const charges = await prisma.subscriptionCharge.findMany({
      where: { periodId: period.id },
      select: { attempt: true, amountMinor: true, status: true },
    });
    expect(charges).toEqual([
      expect.objectContaining({
        attempt: 1,
        amountMinor: 49_900n,
        status: SubscriptionChargeStatus.pending,
      }),
    ]);

    const events = await prisma.subscriptionEvent.count({
      where: { subscriptionId, type: 'daily_charge_opened' },
    });
    expect(events).toBe(1);
    expect(summaries.reduce((total, item) => total + item.charged, 0)).toBe(1);
  });

  it('revocar el consentimiento impide el cobro automÃ¡tico', async () => {
    const due = new Date('2027-01-01T00:00:00.000Z');
    const now = new Date('2027-01-02T00:00:00.000Z');
    const { subscriptionId } = await createFixture({
      planId: 'basic',
      currentPeriodStart: new Date('2026-12-01T00:00:00.000Z'),
      currentPeriodEnd: due,
      nextChargeAt: due,
      autoChargeConsentAt: new Date('2026-12-01T00:00:00.000Z'),
      autoChargeRevokedAt: new Date('2026-12-20T00:00:00.000Z'),
    });

    await runDaily(now);

    // Sin consentimiento no hay sesiÃ³n ni cargo; la deuda del perÃ­odo queda
    // registrada para que la sede la pague desde el portal.
    const charges = await prisma.subscriptionCharge.count({
      where: { subscriptionId },
    });
    expect(charges).toBe(0);
    const periods = await prisma.subscriptionPeriod.findMany({
      where: { subscriptionId },
      select: { status: true, amountMinor: true },
    });
    expect(periods).toEqual([
      { status: SubscriptionPeriodStatus.pending, amountMinor: 49_900n },
    ]);
    const events = await prisma.subscriptionEvent.count({
      where: { subscriptionId, type: 'daily_charge_opened' },
    });
    expect(events).toBe(0);
  });

  it('el consentimiento de cobro automÃ¡tico se concede una sola vez', async () => {
    const { establishmentId, subscriptionId } = await createFixture();

    const first = await consents.grantAutoChargeConsent(
      establishmentId,
      actorId,
      PRICED_AT,
    );
    const second = await consents.grantAutoChargeConsent(
      establishmentId,
      actorId,
      new Date(PRICED_AT.getTime() + 60_000),
    );

    expect(first.autoChargeConsent.grantedAt).toBe(PRICED_AT.toISOString());
    expect(second.autoChargeConsent.grantedAt).toBe(PRICED_AT.toISOString());

    const events = await prisma.subscriptionEvent.count({
      where: { subscriptionId, type: 'auto_charge_consent_granted' },
    });
    expect(events).toBe(1);
  });

  it('un perÃ­odo anterior a la columna toma su plan del importe y no asciende la sede', async () => {
    const { establishmentId, subscriptionId } = await createFixture({ planId: 'premium' });
    await prisma.subscription.update({
      where: { id: subscriptionId },
      data: { priceMinor: 99_900n },
    });

    // PerÃ­odo creado antes de que existiera `plan_id`, por el precio BÃ¡sico.
    const period = await prisma.subscriptionPeriod.create({
      data: {
        subscriptionId,
        startsAt: CYCLE_START,
        endsAt: CYCLE_END,
        dueAt: CYCLE_START,
        amountMinor: 49_900n,
        currency: 'COP',
        status: SubscriptionPeriodStatus.pending,
      },
      select: { id: true },
    });
    const charge = await prisma.subscriptionCharge.create({
      data: {
        subscriptionId,
        periodId: period.id,
        attempt: 1,
        reference: `sub_${randomUUID()}`,
        amountMinor: 49_900n,
        currency: 'COP',
      },
      select: { reference: true },
    });

    (gateway.parseConfirmation as jest.Mock).mockReturnValue(
      confirmationOf({ reference: charge.reference, amountMinor: 49_900n }),
    );
    const result = await confirmations.handleConfirmation({}, PRICED_AT);

    expect(result).toMatchObject({ chargeStatus: 'paid', appliedPlanId: 'basic' });
    const applied = await prisma.subscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      select: { planId: true, priceMinor: true, currentPeriodStart: true },
    });
    expect(applied).toEqual({
      planId: 'basic',
      priceMinor: 49_900n,
      currentPeriodStart: CYCLE_START,
    });
    const establishment = await prisma.establishment.findUniqueOrThrow({
      where: { id: establishmentId },
      select: { planId: true },
    });
    expect(establishment.planId).toBe('basic');
    // La migraciÃ³n no rellenÃ³ la columna: sigue sin evidencia explÃ­cita.
    const stored = await prisma.subscriptionPeriod.findUniqueOrThrow({
      where: { id: period.id },
      select: { planId: true, status: true },
    });
    expect(stored).toEqual({ planId: null, status: SubscriptionPeriodStatus.paid });
  });

  async function supersededPeriodFixture(): Promise<{
    establishmentId: string;
    subscriptionId: string;
    periodId: string;
    reference: string;
  }> {
    const renewalStart = new Date('2027-02-01T00:00:00.000Z');
    const fixture = await createFixture({
      planId: 'premium',
      currentPeriodStart: renewalStart,
      currentPeriodEnd: new Date('2027-03-01T00:00:00.000Z'),
      nextChargeAt: new Date('2027-03-01T00:00:00.000Z'),
    });
    await prisma.subscription.update({
      where: { id: fixture.subscriptionId },
      data: { priceMinor: 99_900n },
    });

    // Ciclo del contrato anterior: la recontrataciÃ³n lo dejÃ³ `skipped`.
    const period = await prisma.subscriptionPeriod.create({
      data: {
        subscriptionId: fixture.subscriptionId,
        startsAt: CYCLE_START,
        endsAt: CYCLE_END,
        dueAt: CYCLE_START,
        amountMinor: 49_900n,
        currency: 'COP',
        planId: 'basic',
        status: SubscriptionPeriodStatus.skipped,
      },
      select: { id: true },
    });
    const charge = await prisma.subscriptionCharge.create({
      data: {
        subscriptionId: fixture.subscriptionId,
        periodId: period.id,
        attempt: 1,
        reference: `sub_${randomUUID()}`,
        amountMinor: 49_900n,
        currency: 'COP',
      },
      select: { reference: true },
    });

    return {
      establishmentId: fixture.establishmentId,
      subscriptionId: fixture.subscriptionId,
      periodId: period.id,
      reference: charge.reference,
    };
  }

  it('un cobro aprobado de un perÃ­odo skipped no desplaza el contrato nuevo', async () => {
    const fixture = await supersededPeriodFixture();
    (gateway.parseConfirmation as jest.Mock).mockReturnValue(
      confirmationOf({ reference: fixture.reference, amountMinor: 49_900n }),
    );

    const result = await confirmations.handleConfirmation({}, PRICED_AT);

    expect(result).toMatchObject({ chargeStatus: 'paid_unmatched' });
    const subscription = await prisma.subscription.findUniqueOrThrow({
      where: { id: fixture.subscriptionId },
      select: { planId: true, status: true, currentPeriodEnd: true },
    });
    expect(subscription).toEqual({
      planId: 'premium',
      status: SubscriptionStatus.active,
      currentPeriodEnd: new Date('2027-03-01T00:00:00.000Z'),
    });
    const establishment = await prisma.establishment.findUniqueOrThrow({
      where: { id: fixture.establishmentId },
      select: { planId: true },
    });
    expect(establishment.planId).toBe('premium');
    const period = await prisma.subscriptionPeriod.findUniqueOrThrow({
      where: { id: fixture.periodId },
      select: { status: true },
    });
    expect(period.status).toBe(SubscriptionPeriodStatus.skipped);
    const events = await prisma.subscriptionEvent.count({
      where: {
        subscriptionId: fixture.subscriptionId,
        type: 'payment_requires_reconciliation',
      },
    });
    expect(events).toBe(1);
  });

  it('un rechazo tardÃ­o de un perÃ­odo skipped no pausa el contrato nuevo', async () => {
    const fixture = await supersededPeriodFixture();
    (gateway.parseConfirmation as jest.Mock).mockReturnValue(
      confirmationOf({
        reference: fixture.reference,
        amountMinor: 49_900n,
        status: 'declined',
        rawStatus: 'Rechazada',
      }),
    );

    const result = await confirmations.handleConfirmation({}, PRICED_AT);

    expect(result).toMatchObject({
      chargeStatus: 'declined',
      subscriptionStatus: SubscriptionStatus.active,
      appliedPlanId: 'premium',
    });
    const subscription = await prisma.subscription.findUniqueOrThrow({
      where: { id: fixture.subscriptionId },
      select: { status: true, planId: true, pausedAt: true },
    });
    expect(subscription).toEqual({
      status: SubscriptionStatus.active,
      planId: 'premium',
      pausedAt: null,
    });
    const establishment = await prisma.establishment.findUniqueOrThrow({
      where: { id: fixture.establishmentId },
      select: { planId: true },
    });
    expect(establishment.planId).toBe('premium');
    const period = await prisma.subscriptionPeriod.findUniqueOrThrow({
      where: { id: fixture.periodId },
      select: { status: true },
    });
    expect(period.status).toBe(SubscriptionPeriodStatus.skipped);
  });

  it('dos altas simultÃ¡neas sobre una vencida abren una sola sesiÃ³n', async () => {
    const { establishmentId, subscriptionId } = await createFixture({
      status: SubscriptionStatus.expired,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      nextChargeAt: null,
    });

    const results = await Promise.allSettled([
      payments.start(
        establishmentId,
        actorId,
        { planId: 'basic', periodicity: 'monthly' },
        PRICED_AT,
      ),
      payments.start(
        establishmentId,
        actorId,
        { planId: 'basic', periodicity: 'monthly' },
        PRICED_AT,
      ),
    ]);

    // La fila se reclama antes de abrir sesiÃ³n: solo una llega al gateway.
    expect(sessionCount).toBe(1);
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter(
      (item): item is PromiseRejectedResult => item.status === 'rejected',
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({
      code: 'SUBSCRIPTION_ALREADY_EXISTS',
    });

    const periods = await prisma.subscriptionPeriod.count({
      where: { subscriptionId },
    });
    const charges = await prisma.subscriptionCharge.count({
      where: { subscriptionId },
    });
    expect({ periods, charges }).toEqual({ periods: 1, charges: 1 });
  });

  it('el cron cobra el importe y la moneda persistidos del perÃ­odo', async () => {
    const due = new Date('2027-01-01T00:00:00.000Z');
    const now = new Date('2027-01-02T00:00:00.000Z');
    const { subscriptionId } = await createFixture({
      planId: 'basic',
      currentPeriodStart: new Date('2026-12-01T00:00:00.000Z'),
      currentPeriodEnd: due,
      nextChargeAt: due,
      autoChargeConsentAt: new Date('2026-12-01T00:00:00.000Z'),
    });

    // PerÃ­odo ya abierto con un importe pactado distinto al del catÃ¡logo.
    const period = await prisma.subscriptionPeriod.create({
      data: {
        subscriptionId,
        startsAt: due,
        endsAt: CYCLE_END,
        dueAt: due,
        amountMinor: 12_345n,
        currency: 'COP',
        planId: 'basic',
        status: SubscriptionPeriodStatus.pending,
      },
      select: { id: true },
    });

    await runDaily(now);

    // El gateway de este suite no es un doble de jest: se comprueba el cargo
    // persistido, que es lo que el cobro habrÃ­a enviado.
    const charge = await prisma.subscriptionCharge.findUniqueOrThrow({
      where: { periodId_attempt: { periodId: period.id, attempt: 1 } },
      select: { amountMinor: true, currency: true },
    });
    expect(charge).toEqual({ amountMinor: 12_345n, currency: 'COP' });
    expect(sessionCount).toBe(1);
  });
});
