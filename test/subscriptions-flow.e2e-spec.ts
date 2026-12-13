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

/**
 * Flujo de suscripciones contra PostgreSQL real.
 *
 * Las pruebas unitarias usan dobles de Prisma; este suite comprueba lo que solo
 * la base puede decir: el `FOR UPDATE` del webhook, el backfill de
 * `subscription_periods.plan_id`, la unicidad del período y del cargo, y el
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

describe('Suscripciones — flujo contra PostgreSQL', () => {
  let prisma: PrismaService;
  let lifecycle: SubscriptionLifecycleService;
  let confirmations: SubscriptionConfirmationsService;
  let billing: SubscriptionBillingService;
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

  const confirmationOf = (
    overrides: Partial<GatewayConfirmation> = {},
  ): GatewayConfirmation => ({
    reference: 'sub_ref',
    // Referencias únicas: la base tiene índices únicos sobre ambas columnas.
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
        slug: `pr80-${randomUUID()}`,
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
      data: { email: `pr80-${randomUUID()}@example.test` },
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
    );
    consents = new SubscriptionConsentService(prisma, logger as never);
  });

  beforeEach(() => {
    sessionCount = 0;
    (gateway.parseConfirmation as jest.Mock).mockReset();
  });

  afterAll(async () => {
    if (created.length > 0) {
      await prisma.establishment.deleteMany({ where: { id: { in: created } } });
    }
    await prisma.user.deleteMany({ where: { id: actorId } });
    await prisma.$disconnect();
  });

  it('cotiza, confirma diez minutos después y aplica el plan solo con el pago', async () => {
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
    // Confirmar la cotización no mueve el plan.
    expect(pending.planId).toBe('basic');
    expect(pending.pendingPlanId).toBe('premium');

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

  it('la cotización del 17 de diciembre (24.193) vale también a las 00:10', async () => {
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
    expect(subscription).toEqual({ planId: 'basic', pendingPlanId: 'premium' });
  });

  it('rechaza la cotización de un ciclo que ya terminó', async () => {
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

  it('el cron cobra el período con el plan comprado y el pago lo activa', async () => {
    const due = new Date('2027-01-01T00:00:00.000Z');
    const now = new Date('2027-01-02T00:00:00.000Z');
    const { establishmentId, subscriptionId } = await createFixture({
      planId: 'basic',
      currentPeriodStart: new Date('2026-12-01T00:00:00.000Z'),
      currentPeriodEnd: due,
      nextChargeAt: due,
      autoChargeConsentAt: new Date('2026-12-01T00:00:00.000Z'),
    });

    await billing.runDailyBilling(now);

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

    // El cron no vuelve a cobrar el período ya pagado.
    const second = await billing.runDailyBilling(now);
    expect(second.charged).toBe(0);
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

    const first = await billing.runDailyBilling(now);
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

    // Segunda pasada: la fila ya no está vencida y el evento sigue siendo uno.
    await billing.runDailyBilling(new Date('2027-01-03T00:00:00.000Z'));
    const events = await prisma.subscriptionEvent.count({
      where: { subscriptionId, type: 'subscription_expired' },
    });
    expect(events).toBe(1);
  });

  it('el cron atraviesa cien vencidas bloqueadas y llega a la siguiente', async () => {
    const due = new Date('2027-01-01T00:00:00.000Z');
    const now = new Date('2027-01-01T06:00:00.000Z');

    // Cien sedes que esperan una acción externa (sin consentimiento) y se
    // quedan con su `next_charge_at`: sin cursor, la página se repite y la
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

    await billing.runDailyBilling(now);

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

  it('cobra exactamente una vez con dos ejecuciones simultáneas del cron', async () => {
    const due = new Date('2027-01-01T00:00:00.000Z');
    const now = new Date('2027-01-01T00:10:00.000Z');
    const { subscriptionId } = await createFixture({
      planId: 'basic',
      currentPeriodStart: new Date('2026-12-01T00:00:00.000Z'),
      currentPeriodEnd: due,
      nextChargeAt: due,
      autoChargeConsentAt: new Date('2026-12-01T00:00:00.000Z'),
    });

    // Dos crons solapados: el período es único por fecha de inicio y el cargo
    // único por (periodo, intento), así que solo uno inserta.
    const summaries = await Promise.all([
      billing.runDailyBilling(now),
      billing.runDailyBilling(now),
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

  it('revocar el consentimiento impide el cobro automático', async () => {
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

    await billing.runDailyBilling(now);

    // Sin consentimiento no hay sesión ni cargo; la deuda del período queda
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

  it('el consentimiento de cobro automático se concede una sola vez', async () => {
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
});
