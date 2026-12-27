import { SubscriptionConsentType, SubscriptionStatus } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService } from '@/config/app-config.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  SubscriptionsService,
} from '@/modules/subscriptions/subscriptions.service';
import { PLAN_CATALOG } from '@/modules/subscriptions/plan-catalog';
import type {
  PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import { lockQuery, lockedSubscriptionRow } from './mocks/payment-reservation.mock';
import { ACTOR_ID, BASIC_PLAN_NAME, CHARGE_REFERENCE, CHARGE_ROW_ID, CURRENCY, ENTERPRISE_PLAN_NAME, ESTABLISHMENT_ID, FREE_PLAN_NAME, GATEWAY_BASE_URL, GATEWAY_CHECKOUT_SCRIPT_URL, LOCAL_API_PUBLIC_URL, LOCAL_WEBHOOK_URL, LOCAL_WEB_APP_URL, PREMIUM_PLAN_NAME, QUOTE_ID, SECOND_CHARGE_REFERENCE, SECOND_CHARGE_ROW_ID, SUBSCRIPTION_ID } from './mocks/subscription-fixtures';
import { RECONCILIATION_REFERENCE } from './mocks/subscription-reconciliation.mock';

const NOW = new Date('2026-12-17T00:00:00.000Z');
const PERIOD_START = new Date('2026-12-01T00:00:00.000Z');
const PERIOD_END = new Date('2027-01-01T00:00:00.000Z');

const BASIC_PLAN = PLAN_CATALOG.find((plan) => plan.id === 'basic')!;

interface SubscriptionRow {
  id: string;
  establishmentId: string;
  planId: string;
  status: SubscriptionStatus;
  periodicity: string;
  priceMinor: bigint;
  currency: string;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  nextChargeAt: Date | null;
  autoRenew: boolean;
  autoChargeConsentAt: Date | null;
  autoChargeRevokedAt: Date | null;
  cancelAtPeriodEnd: boolean;
  pendingPlanId: string | null;
  pendingPlanEffectiveAt: Date | null;
  providerTokenRef: string | null;
  maskedCard: string | null;
  pausedAt: Date | null;
  lastFailureAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  periods: unknown[];
  charges: unknown[];
  consents: {
    id: string;
    type: SubscriptionConsentType;
    grantedAt: Date;
    revokedAt: Date | null;
  }[];
}

function subscriptionRow(overrides: Partial<SubscriptionRow> = {}): SubscriptionRow {
  return {
    id: SUBSCRIPTION_ID,
    establishmentId: ESTABLISHMENT_ID,
    planId: 'basic',
    status: SubscriptionStatus.active,
    periodicity: 'monthly',
    priceMinor: 49_900n,
    currency: CURRENCY,
    currentPeriodStart: PERIOD_START,
    currentPeriodEnd: PERIOD_END,
    nextChargeAt: PERIOD_END,
    autoRenew: true,
    autoChargeConsentAt: null,
    autoChargeRevokedAt: null,
    cancelAtPeriodEnd: false,
    pendingPlanId: null,
    pendingPlanEffectiveAt: null,
    providerTokenRef: null,
    maskedCard: null,
    pausedAt: null,
    lastFailureAt: null,
    createdAt: PERIOD_START,
    updatedAt: PERIOD_START,
    periods: [],
    charges: [],
    consents: [],
    ...overrides,
  };
}

interface Mocks {
  config: { env: { WEB_APP_URL: string; SUBSCRIPTIONS_TRANSFER_DESTINATION?: string } };
  service: SubscriptionsService;
  prisma: {
    subscription: {
      findUnique: jest.Mock;
      findMany: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
      updateManyAndReturn: jest.Mock;
    };
    subscriptionPeriod: {
      findFirst: jest.Mock;
      findUnique: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
    };
    subscriptionCharge: {
      findFirst: jest.Mock;
      findMany: jest.Mock;
      findUnique: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
    subscriptionQuote: {
      findFirst: jest.Mock;
      findUnique: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
    subscriptionConsent: { create: jest.Mock; updateMany: jest.Mock };
    subscriptionEvent: { create: jest.Mock };
    establishment: { update: jest.Mock };
    plan: { findMany: jest.Mock; findUnique: jest.Mock };
    $transaction: jest.Mock;
  };
  tx: {
    $queryRaw: jest.Mock;
    $executeRaw: jest.Mock;
    subscription: {
      findUnique: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
      findUniqueOrThrow: jest.Mock;
    };
    subscriptionPeriod: { create: jest.Mock; update: jest.Mock };
    subscriptionCharge: {
      create: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
      deleteMany: jest.Mock;
      findFirst: jest.Mock;
      findMany: jest.Mock;
      findUnique: jest.Mock;
    };
    subscriptionQuote: {
      findFirst: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
    subscriptionConsent: {
      create: jest.Mock;
      updateMany: jest.Mock;
      update: jest.Mock;
    };
    subscriptionEvent: { create: jest.Mock };
    establishment: { update: jest.Mock };
  };
  logger: { raw: { info: jest.Mock; warn: jest.Mock } };
  gateway: { createCheckoutSession: jest.Mock; parseConfirmation: jest.Mock };
}

function buildService(
  row: SubscriptionRow | null = subscriptionRow(),
  clock: () => Date = () => NOW,
): Mocks {
  const tx: Mocks['tx'] = {
    // Los bloqueos compartidos contestan la fila de su tabla. El contrato
    // bloqueado es el de la fila por omisión: su ciclo vence en PERIOD_END, que
    // es el inicio del período que cobra la pasada diaria.
    $queryRaw: jest.fn(
      lockQuery({
        subscription: [
          lockedSubscriptionRow({
            current_period_start: PERIOD_START,
            current_period_end: PERIOD_END,
          }),
        ],
      }),
    ),
    $executeRaw: jest.fn().mockResolvedValue(1),
    subscription: {
      findUnique: jest.fn().mockResolvedValue(row),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn(async () => row),
    },
    subscriptionPeriod: { create: jest.fn(), update: jest.fn() },
    subscriptionCharge: {
      create: jest.fn().mockResolvedValue({ id: 'charge-q', reference: CHARGE_REFERENCE }),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    subscriptionQuote: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    subscriptionConsent: {
      create: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn(),
    },
    subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
    establishment: { update: jest.fn().mockResolvedValue({ id: ESTABLISHMENT_ID }) },
  };

  const prisma: Mocks['prisma'] = {
    subscription: {
      findUnique: jest.fn().mockResolvedValue(row),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) =>
        subscriptionRow(data as Partial<SubscriptionRow>),
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      updateManyAndReturn: jest
        .fn()
        .mockResolvedValue([{ updatedAt: PERIOD_START }]),
    },
    subscriptionPeriod: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'period-1' }),
      update: jest.fn(),
    },
    subscriptionCharge: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest
        .fn()
        .mockResolvedValue({ id: CHARGE_ROW_ID, reference: CHARGE_REFERENCE }),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    subscriptionQuote: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    subscriptionConsent: {
      create: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
    establishment: { update: jest.fn().mockResolvedValue({ id: ESTABLISHMENT_ID }) },
    plan: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    $transaction: jest.fn(async (callback: (client: unknown) => unknown) =>
      callback(tx),
    ),
  };

  // La reclamación del ascenso y el descenso escriben dentro de la transacción:
  // los dobles se comparten con el cliente Prisma para que cada test configure
  // el estado en un solo sitio.
  const billingRedemption = { findUnique: jest.fn().mockResolvedValue(null) };
  Object.assign(tx, { billingRedemption });
  Object.assign(prisma, { billingRedemption });
  tx.subscriptionPeriod.create = prisma.subscriptionPeriod.create;
  prisma.subscriptionCharge.create = tx.subscriptionCharge.create;
  tx.subscription.findUnique = prisma.subscription.findUnique;
  tx.subscription.update = prisma.subscription.update;
  tx.subscriptionQuote.findFirst = prisma.subscriptionQuote.findFirst;
  tx.subscriptionQuote.create = prisma.subscriptionQuote.create;
  tx.subscriptionEvent.create = prisma.subscriptionEvent.create;
  tx.subscriptionCharge.findFirst = prisma.subscriptionCharge.findFirst;
  tx.subscriptionCharge.findMany = prisma.subscriptionCharge.findMany;

  const logger = { raw: { info: jest.fn(), warn: jest.fn() } };
  const gateway = {
    createCheckoutSession: jest.fn().mockResolvedValue({
      sessionId: 'sess-1',
      checkoutScriptUrl: GATEWAY_CHECKOUT_SCRIPT_URL,
      testMode: true,
      amountMinor: 49_900n,
    }),
    parseConfirmation: jest.fn(),
    verifyConfirmation: jest.fn().mockResolvedValue(undefined),
  };
  const config = {
    davipayConfig: {
      baseUrl: GATEWAY_BASE_URL,
      checkoutScriptUrl: GATEWAY_CHECKOUT_SCRIPT_URL,
      publicKey: 'pub',
      privateKey: 'priv',
      customerId: 'customer',
      pKey: 'pkey',
      testMode: true,
      rejectInternational: true,
      internationalSurchargeRate: 0.008,
    },
    apiPublicUrl: LOCAL_API_PUBLIC_URL,
    env: { WEB_APP_URL: LOCAL_WEB_APP_URL },
  };

  const service = new SubscriptionsService(
    prisma as unknown as PrismaService,
    config as unknown as AppConfigService,
    logger as unknown as AppLogger,
    gateway as unknown as PaymentGateway,
    clock,
  );

  return { service, prisma, tx, logger, gateway, config };
}

describe('SubscriptionsService — catálogo y plan vigente', () => {
  it('devuelve el catálogo con precios por periodicidad', async () => {
    const { service } = buildService();

    const catalog = await service.listPlans();

    expect(catalog.plans.map((plan) => plan.id)).toEqual([
      'free',
      'basic',
      'premium',
    ]);
    expect(catalog.plans[1].prices).toEqual({
      monthly: '49900',
      quarterly: '134730',
      yearly: '479040',
    });
    expect(catalog.plans[0].prices).toBeNull();
  });

  it('una sede sin suscripción queda en Free', async () => {
    const { service } = buildService(null);

    const view = await service.getCurrent(ESTABLISHMENT_ID);

    expect(view.status).toBe('none');
    expect(view.effectivePlanId).toBe('free');
    expect(view.nextChargeAt).toBeNull();
    expect(view.transferDestination).toBeUndefined();
  });

  it('expone el destino configurado para el primer pago de la sede', async () => {
    const { service, config } = buildService(null);
    config.env.SUBSCRIPTIONS_TRANSFER_DESTINATION = ' Llave de prueba ';
    const view = await service.getCurrent(ESTABLISHMENT_ID);
    expect(view.transferDestination).toBe('Llave de prueba');
  });

  it('pausada vuelve a límites Free y expone el historial corto', async () => {
    const { service } = buildService(
      subscriptionRow({
        status: SubscriptionStatus.paused,
        pausedAt: NOW,
        periods: [
          {
            id: 'p1',
            startsAt: PERIOD_START,
            endsAt: PERIOD_END,
            dueAt: PERIOD_START,
            amountMinor: 49_900n,
            currency: CURRENCY,
            status: 'failed',
            paidAt: null,
          },
        ],
      }),
    );

    const view = await service.getCurrent(ESTABLISHMENT_ID);

    expect(view.planId).toBe('basic');
    expect(view.effectivePlanId).toBe('free');
    expect(view.effectiveLimits).toEqual({ spaces: 1, monthlyBookings: 50 });
    expect(view.periods[0]).toMatchObject({ status: 'failed' });
  });
});

describe('SubscriptionsService — catálogo público', () => {
  it('publica la oferta activa con precios, periodicidades y prestaciones', async () => {
    const { service, prisma } = buildService();
    prisma.plan.findMany.mockResolvedValue([
      {
        id: 'premium',
        name: PREMIUM_PLAN_NAME,
        benefits: [
          { capabilityCode: 'eventos.gestionar', label: 'Eventos' },
          { capabilityCode: 'noticias.crear', label: 'Noticias' },
        ],
      },
      { id: 'free', name: FREE_PLAN_NAME, benefits: [] },
    ]);

    const catalog = await service.publicCatalog();

    expect(catalog.currency).toBe(CURRENCY);
    expect(catalog.periodicities).toEqual(['monthly', 'quarterly', 'yearly']);
    expect(catalog.plans.map((plan) => plan.id)).toEqual(['free', 'premium']);
    expect(catalog.plans[0]).toEqual({
      id: 'free',
      name: FREE_PLAN_NAME,
      prices: null,
      benefits: [],
    });
    expect(catalog.plans[1].prices).toEqual({
      monthly: expect.stringMatching(/^\d+$/),
      quarterly: expect.stringMatching(/^\d+$/),
      yearly: expect.stringMatching(/^\d+$/),
    });
    expect(catalog.plans[1].benefits).toEqual([
      { capability: 'eventos.gestionar', label: 'Eventos' },
      { capability: 'noticias.crear', label: 'Noticias' },
    ]);
  });

  it('mantiene la forma pública de /subscriptions/plans sin datos internos', async () => {
    const { service, prisma } = buildService();
    prisma.plan.findMany.mockResolvedValue([
      { id: 'basic', name: BASIC_PLAN_NAME, benefits: [] },
    ]);

    const catalog = await service.publicCatalog();

    expect(Object.keys(catalog).sort()).toEqual([
      'currency',
      'periodicities',
      'plans',
    ]);
    expect(Object.keys(catalog.plans[0]).sort()).toEqual([
      'benefits',
      'id',
      'name',
      'prices',
    ]);
    // Precios idénticos a los del catálogo privado, sin `tier` ni `limits`.
    expect(catalog.plans[0].prices).toEqual({
      monthly: BASIC_PLAN.prices!.monthly.toString(),
      quarterly: BASIC_PLAN.prices!.quarterly.toString(),
      yearly: BASIC_PLAN.prices!.yearly.toString(),
    });

    const serialized = JSON.stringify(catalog);
    for (const internal of [
      '"tier"',
      '"limits"',
      '"checkout"',
      '"establishmentId"',
      '"planId"',
      '"subscription"',
      '"consents"',
      '"autoCharge"',
    ]) {
      expect(serialized).not.toContain(internal);
    }
  });

  it('solo publica la oferta del catálogo comercial presente en la base', async () => {
    const { service, prisma } = buildService();
    prisma.plan.findMany.mockResolvedValue([
      { id: 'enterprise', name: ENTERPRISE_PLAN_NAME, benefits: [] },
    ]);

    const catalog = await service.publicCatalog();

    expect(catalog.plans).toEqual([]);
  });

  it('consulta solo planes y beneficios: nunca sedes, cobros ni consentimientos', async () => {
    const { service, prisma } = buildService();

    await service.publicCatalog();

    expect(prisma.plan.findMany).toHaveBeenCalledWith({
      select: {
        id: true,
        name: true,
        benefits: {
          select: { capabilityCode: true, label: true },
          orderBy: { capabilityCode: 'asc' },
        },
      },
    });
  });
});

describe('SubscriptionsService — cotización de ascenso', () => {
  it('prorratea el resto del ciclo y no toca la suscripción', async () => {
    const { service, prisma } = buildService();
    prisma.subscriptionQuote.create.mockResolvedValue({
      id: QUOTE_ID,
      fromPlanId: 'basic',
      toPlanId: 'premium',
      amountMinor: 24_193n,
      currency: CURRENCY,
      remainingDays: 15,
      periodStart: PERIOD_START,
      periodEnd: PERIOD_END,
      expiresAt: new Date(NOW.getTime() + 30 * 60 * 1000),
    });

    const quote = await service.quoteUpgrade(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      'premium',
      NOW,
    );

    expect(quote.amountMinor).toBe('24193');
    expect(quote.remainingDays).toBe(15);
    expect(prisma.subscriptionQuote.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subscriptionId: SUBSCRIPTION_ID,
        fromPlanId: 'basic',
        toPlanId: 'premium',
        amountMinor: 24_193n,
      }),
    });
    expect(prisma.subscription.update).not.toHaveBeenCalled();
  });

  it('rechaza cotizar si el plan no es superior', async () => {
    const { service } = buildService();

    await expect(
      service.quoteUpgrade(ESTABLISHMENT_ID, ACTOR_ID, 'basic', NOW),
    ).rejects.toMatchObject({ status: 409, code: 'NOT_AN_UPGRADE' });
  });

  it('rechaza cotizar una suscripción que no está activa', async () => {
    const { service } = buildService(
      subscriptionRow({ status: SubscriptionStatus.paused }),
    );

    await expect(
      service.quoteUpgrade(ESTABLISHMENT_ID, ACTOR_ID, 'premium', NOW),
    ).rejects.toMatchObject({ status: 409, code: 'SUBSCRIPTION_NOT_ACTIVE' });
  });
});

describe('SubscriptionsService — descenso al próximo ciclo', () => {
  it('programa el cambio al fin del período y activa la cancelación con Free', async () => {
    const { service, prisma } = buildService();
    prisma.subscription.update.mockResolvedValue(
      subscriptionRow({
        pendingPlanId: 'free',
        pendingPlanEffectiveAt: PERIOD_END,
        cancelAtPeriodEnd: true,
      }),
    );

    const view = await service.scheduleDowngrade(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      'free',
      NOW,
    );

    expect(prisma.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          pendingPlanId: 'free',
          pendingPlanEffectiveAt: PERIOD_END,
          cancelAtPeriodEnd: true,
        },
      }),
    );
    expect(view.pendingChange).toEqual({
      planId: 'free',
      effectiveAt: PERIOD_END.toISOString(),
    });
    // El plan actual no cambia hasta el próximo ciclo.
    expect(view.planId).toBe('basic');
  });

  it('no permite programar un plan superior ni el mismo', async () => {
    const { service } = buildService();

    await expect(
      service.scheduleDowngrade(ESTABLISHMENT_ID, ACTOR_ID, 'premium', NOW),
    ).rejects.toMatchObject({ code: 'NOT_A_DOWNGRADE' });
    await expect(
      service.scheduleDowngrade(ESTABLISHMENT_ID, ACTOR_ID, 'basic', NOW),
    ).rejects.toMatchObject({ code: 'SAME_PLAN' });
  });
});

describe('SubscriptionsService — consentimientos', () => {
  it('concede una sola vez cada consentimiento de datos', async () => {
    const { service, prisma } = buildService(
      subscriptionRow({
        consents: [
          {
            id: 'c1',
            type: SubscriptionConsentType.stored_reference,
            grantedAt: NOW,
            revokedAt: null,
          },
        ],
      }),
    );

    const first = await service.grantConsent(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      SubscriptionConsentType.stored_reference,
      NOW,
    );
    const second = await service.grantConsent(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      SubscriptionConsentType.stored_reference,
      NOW,
    );

    expect(first).toEqual({
      granted: true,
      grantedAt: NOW.toISOString(),
      revokedAt: null,
    });
    expect(second.granted).toBe(true);
    expect(prisma.subscriptionConsent.create).not.toHaveBeenCalled();
  });

  it('revocar borra la referencia tokenizada y el dato enmascarado', async () => {
    const consent = {
      id: 'c1',
      type: SubscriptionConsentType.stored_reference,
      grantedAt: PERIOD_START,
      revokedAt: null,
    };
    const { service, tx } = buildService(
      subscriptionRow({ consents: [consent] }),
    );
    tx.subscriptionConsent.updateMany.mockResolvedValue({ count: 1 });

    await service.revokeConsent(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      SubscriptionConsentType.stored_reference,
      NOW,
    );

    // La revocación se reclama condicionalmente: solo la fila que sigue vigente
    // se revoca, y el borrado y el evento van en la misma transacción.
    expect(tx.subscriptionConsent.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', revokedAt: null },
      data: { revokedAt: NOW, revokedByUserId: ACTOR_ID },
    });
    expect(tx.subscription.update).toHaveBeenCalledWith({
      where: { id: SUBSCRIPTION_ID },
      data: { providerTokenRef: null },
    });
    expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'consent_revoked' }),
    });
  });

  it('no revoca dos veces: la segunda petición no escribe ni audita', async () => {
    const consent = {
      id: 'c1',
      type: SubscriptionConsentType.stored_reference,
      grantedAt: PERIOD_START,
      revokedAt: null,
    };
    const { service, tx } = buildService(
      subscriptionRow({ consents: [consent] }),
    );
    tx.subscriptionConsent.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.revokeConsent(
        ESTABLISHMENT_ID,
        ACTOR_ID,
        SubscriptionConsentType.stored_reference,
        NOW,
      ),
    ).rejects.toMatchObject({ status: 404, code: 'CONSENT_NOT_GRANTED' });

    expect(tx.subscription.update).not.toHaveBeenCalled();
    expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
  });

  it('el consentimiento de cobro automático es independiente y revocable', async () => {
    const { service, tx } = buildService();
    tx.subscription.findUniqueOrThrow
      .mockResolvedValueOnce(subscriptionRow({ autoChargeConsentAt: NOW }))
      .mockResolvedValueOnce(
        subscriptionRow({ autoChargeConsentAt: NOW, autoChargeRevokedAt: NOW }),
      );

    const granted = await service.grantAutoChargeConsent(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      NOW,
    );
    const revoked = await service.revokeAutoChargeConsent(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      NOW,
    );

    expect(granted.autoChargeConsent.granted).toBe(true);
    expect(revoked.autoChargeConsent.granted).toBe(false);
    expect(tx.subscriptionConsent.create).not.toHaveBeenCalled();
    expect(tx.subscription.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: SUBSCRIPTION_ID,
          autoChargeConsentAt: { not: null },
          autoChargeRevokedAt: null,
        }),
      }),
    );
  });
});

describe('SubscriptionsService — método de pago', () => {
  it('exige consentimiento antes de aceptar la referencia', async () => {
    const { service } = buildService();

    await expect(
      service.attachPaymentMethod(
        ESTABLISHMENT_ID,
        ACTOR_ID,
        { tokenReference: 'tok_12345678' },
        NOW,
      ),
    ).rejects.toMatchObject({ status: 403, code: 'CONSENT_REQUIRED' });
  });

  it('responde 501 cuando el consentimiento existe pero el proveedor no tokeniza', async () => {
    const { service } = buildService(
      subscriptionRow({
        consents: [
          {
            id: 'c1',
            type: SubscriptionConsentType.stored_reference,
            grantedAt: PERIOD_START,
            revokedAt: null,
          },
          {
            id: 'c2',
            type: SubscriptionConsentType.masked_card_data,
            grantedAt: PERIOD_START,
            revokedAt: null,
          },
        ],
      }),
    );

    await expect(
      service.attachPaymentMethod(
        ESTABLISHMENT_ID,
        ACTOR_ID,
        { tokenReference: 'tok_12345678', maskedCard: '**** 1234' },
        NOW,
      ),
    ).rejects.toMatchObject({
      status: 501,
      code: 'PROVIDER_TOKENIZATION_UNSUPPORTED',
    });
  });

  it('exige al menos un dato y nunca escribe sin contrato', async () => {
    const { service } = buildService(
      subscriptionRow({
        consents: [
          {
            id: 'c1',
            type: SubscriptionConsentType.stored_reference,
            grantedAt: PERIOD_START,
            revokedAt: null,
          },
        ],
      }),
    );

    await expect(
      service.attachPaymentMethod(ESTABLISHMENT_ID, ACTOR_ID, {}, NOW),
    ).rejects.toMatchObject({ code: 'PAYMENT_METHOD_EMPTY' });
    expect((await service.listPlans()).plans).toHaveLength(3);
  });
});

describe('SubscriptionsService — errores de dominio', () => {
  it('404 cuando la sede no tiene suscripción', async () => {
    const { service } = buildService(null);

    await expect(
      service.scheduleDowngrade(ESTABLISHMENT_ID, ACTOR_ID, 'free', NOW),
    ).rejects.toBeInstanceOf(AppError);
    await expect(
      service.scheduleDowngrade(ESTABLISHMENT_ID, ACTOR_ID, 'free', NOW),
    ).rejects.toMatchObject({ status: 404, code: 'SUBSCRIPTION_NOT_FOUND' });
  });
});

function webhookRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    charge_id: CHARGE_ROW_ID,
    subscription_id: SUBSCRIPTION_ID,
    period_id: 'period-1',
    quote_id: null,
    charge_status: 'pending',
    provider_transaction_id: null,
    charge_provider_ref: null,
    reference: CHARGE_REFERENCE,
    amount_minor: 49_900n,
    currency: CURRENCY,
    subscription_status: 'pending_payment',
    establishment_id: ESTABLISHMENT_ID,
    plan_id: 'basic',
    periodicity: 'monthly',
    pending_plan_id: null,
    pending_plan_effective_at: null,
    current_period_start: PERIOD_START,
    current_period_end: PERIOD_END,
    paused_at: null,
    period_starts_at: PERIOD_START,
    period_ends_at: PERIOD_END,
    period_plan_id: null,
    period_status: 'pending',
    to_plan_id: null,
    quote_period_start: null,
    quote_period_end: null,
    ...overrides,
  };
}

function confirmation(overrides: Record<string, unknown> = {}) {
  return {
    reference: CHARGE_REFERENCE,
    providerRef: RECONCILIATION_REFERENCE,
    providerTransactionId: 'tx-1',
    status: 'approved',
    rawStatus: 'Aceptada',
    amountMinor: 49_900n,
    currency: CURRENCY,
    test: false,
    ...overrides,
  };
}

describe('SubscriptionsService — alta', () => {
  it('abre la sesión de checkout y crea suscripción, período y cargo', async () => {
    const { service, prisma, gateway } = buildService(null);
    prisma.$transaction = jest.fn(async (callback: (client: unknown) => unknown) =>
      callback({
        subscription: { create: jest.fn().mockResolvedValue({ id: SUBSCRIPTION_ID }) },
        subscriptionPeriod: { create: jest.fn().mockResolvedValue({ id: 'period-1' }) },
        subscriptionCharge: {
          create: jest.fn().mockResolvedValue({ id: CHARGE_ROW_ID, reference: CHARGE_REFERENCE }),
        },
        subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
      }),
    );

    const view = await service.start(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      { planId: 'basic', periodicity: 'monthly' },
      NOW,
    );

    expect(gateway.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({
        amountMinor: 49_900n,
        currency: CURRENCY,
        confirmationUrl: LOCAL_WEBHOOK_URL,
      }),
    );
    expect(view).toMatchObject({
      subscriptionId: SUBSCRIPTION_ID,
      amountMinor: '49900',
      checkout: { sessionId: 'sess-1' },
    });
  });

  it('no permite contratar el plan Free', async () => {
    const { service } = buildService(null);

    await expect(
      service.start(
        ESTABLISHMENT_ID,
        ACTOR_ID,
        { planId: 'free', periodicity: 'monthly' },
        NOW,
      ),
    ).rejects.toMatchObject({ code: 'FREE_PLAN_NOT_BILLABLE' });
  });

  it('rechaza un segundo alta de la misma sede', async () => {
    const { service } = buildService();

    await expect(
      service.start(
        ESTABLISHMENT_ID,
        ACTOR_ID,
        { planId: 'basic', periodicity: 'monthly' },
        NOW,
      ),
    ).rejects.toMatchObject({ code: 'SUBSCRIPTION_ALREADY_EXISTS' });
  });

  it('recontrata una suscripción vencida reclamando la fila antes del checkout', async () => {
    const { service, prisma, gateway } = buildService(
      subscriptionRow({ status: SubscriptionStatus.expired, nextChargeAt: null }),
    );
    const reopened = {
      subscription: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      subscriptionPeriod: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({ id: 'period-new' }),
      },
      subscriptionCharge: {
        create: jest.fn().mockResolvedValue({ id: 'charge-new', reference: CHARGE_REFERENCE }),
      },
      subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    prisma.$transaction = jest.fn(async (callback: (client: unknown) => unknown) =>
      callback(reopened),
    );

    const view = await service.start(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      { planId: 'premium', periodicity: 'yearly' },
      NOW,
    );

    // El alta reclama la fila vencida antes de abrir la sesión: una
    // actualización condicional a `expired`, no un `update` dentro de la
    // transacción posterior al checkout.
    expect(prisma.subscription.updateManyAndReturn).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: SUBSCRIPTION_ID, status: SubscriptionStatus.expired },
        data: expect.objectContaining({
          planId: 'premium',
          status: SubscriptionStatus.pending_payment,
          periodicity: 'yearly',
          priceMinor: 959_040n,
        }),
      }),
    );
    const claimOrder = (prisma.subscription.updateManyAndReturn as jest.Mock).mock
      .invocationCallOrder[0];
    const checkoutOrder = (gateway.createCheckoutSession as jest.Mock).mock
      .invocationCallOrder[0];
    expect(claimOrder).toBeLessThan(checkoutOrder);

    // El período que dejó abierto el contrato anterior no se cobra otra vez.
    expect(reopened.subscriptionPeriod.updateMany).toHaveBeenCalledWith({
      where: {
        subscriptionId: SUBSCRIPTION_ID,
        status: { in: ['pending', 'failed'] },
      },
      data: { status: 'skipped' },
    });
    expect(view.subscriptionId).toBe(SUBSCRIPTION_ID);
  });

  it('dos altas simultáneas sobre una vencida: la que pierde la fila no abre checkout', async () => {
    const { service, prisma, gateway } = buildService(
      subscriptionRow({ status: SubscriptionStatus.expired, nextChargeAt: null }),
    );
    // La otra alta reclamó la fila entre la lectura y la actualización.
    prisma.subscription.updateManyAndReturn.mockResolvedValue([]);

    await expect(
      service.start(
        ESTABLISHMENT_ID,
        ACTOR_ID,
        { planId: 'basic', periodicity: 'monthly' },
        NOW,
      ),
    ).rejects.toMatchObject({ status: 409, code: 'SUBSCRIPTION_ALREADY_EXISTS' });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('si el checkout falla, la fila reclamada se devuelve vencida', async () => {
    const { service, prisma, gateway } = buildService(
      subscriptionRow({ status: SubscriptionStatus.expired, nextChargeAt: null }),
    );
    gateway.createCheckoutSession.mockRejectedValue(new Error('gateway down'));

    await expect(
      service.start(
        ESTABLISHMENT_ID,
        ACTOR_ID,
        { planId: 'basic', periodicity: 'monthly' },
        NOW,
      ),
    ).rejects.toThrow('gateway down');
    expect(prisma.subscription.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          id: SUBSCRIPTION_ID,
          status: SubscriptionStatus.pending_payment,
          updatedAt: PERIOD_START,
        },
        data: expect.objectContaining({
          status: SubscriptionStatus.expired,
          planId: 'basic',
        }),
      }),
    );
  });

  it('concurrencia: la violación de unicidad del alta se traduce a 409', async () => {
    const { service, prisma } = buildService(null);
    prisma.$transaction = jest.fn().mockRejectedValue({ code: 'P2002' });

    await expect(
      service.start(
        ESTABLISHMENT_ID,
        ACTOR_ID,
        { planId: 'basic', periodicity: 'monthly' },
        NOW,
      ),
    ).rejects.toMatchObject({ status: 409, code: 'SUBSCRIPTION_ALREADY_EXISTS' });
  });
});

describe('SubscriptionsService — sesión de pago', () => {
  it('reutiliza la sesión viva del período', async () => {
    const { service, prisma, gateway } = buildService();
    prisma.subscriptionPeriod.findFirst.mockResolvedValue({
      id: 'period-1',
      amountMinor: 49_900n,
      currency: CURRENCY,
      startsAt: PERIOD_START,
    });
    prisma.subscriptionCharge.findFirst.mockResolvedValue({
      id: CHARGE_ROW_ID,
      reference: CHARGE_REFERENCE,
      status: 'pending',
      attempt: 1,
      checkoutSessionId: 'sess-live',
    });

    const view = await service.createPaymentSession(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      NOW,
    );

    expect(view.checkout.sessionId).toBe('sess-live');
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('abre un intento nuevo sobre el mismo período tras un rechazo', async () => {
    const { service, prisma, tx, gateway } = buildService();
    prisma.subscriptionPeriod.findFirst.mockResolvedValue({
      id: 'period-1',
      amountMinor: 49_900n,
      currency: CURRENCY,
      startsAt: PERIOD_START,
    });
    prisma.subscriptionCharge.findFirst.mockResolvedValue({
      id: CHARGE_ROW_ID,
      reference: CHARGE_REFERENCE,
      status: 'declined',
      attempt: 1,
      checkoutSessionId: 'sess-old',
    });
    tx.subscriptionCharge.create.mockResolvedValue({
      id: SECOND_CHARGE_ROW_ID,
      reference: SECOND_CHARGE_REFERENCE,
    });

    const view = await service.createPaymentSession(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      NOW,
    );

    expect(gateway.createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(tx.subscriptionCharge.create.mock.invocationCallOrder[0])
      .toBeLessThan(gateway.createCheckoutSession.mock.invocationCallOrder[0]);
    expect(tx.subscriptionCharge.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ attempt: 2 }) }),
    );
    expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'payment_session_created' }),
    });
    expect(view.chargeId).toBe(SECOND_CHARGE_ROW_ID);
  });

  it('409 si no hay período pendiente', async () => {
    const { service, prisma } = buildService();
    prisma.subscriptionPeriod.findFirst.mockResolvedValue(null);

    await expect(
      service.createPaymentSession(ESTABLISHMENT_ID, ACTOR_ID, NOW),
    ).rejects.toMatchObject({ code: 'NOTHING_TO_PAY' });
  });
});

describe('SubscriptionsService — ascenso: solo tras confirmación', () => {
  const quote = {
    id: QUOTE_ID,
    subscriptionId: SUBSCRIPTION_ID,
    fromPlanId: 'basic',
    toPlanId: 'premium',
    amountMinor: 24_193n,
    currency: CURRENCY,
    periodStart: PERIOD_START,
    periodEnd: PERIOD_END,
    remainingDays: 15,
    status: 'pending',
    expiresAt: new Date(NOW.getTime() + 60_000),
    confirmedAt: null,
    createdAt: NOW,
  };

  it('exige confirmed: true y no cobra sin él', async () => {
    const { service, gateway } = buildService();

    await expect(
      service.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, false, NOW),
    ).rejects.toMatchObject({ code: 'UPGRADE_NOT_CONFIRMED' });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('crea el cargo pero no aplica el plan hasta el pago', async () => {
    const { service, prisma, tx } = buildService();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(quote);
    tx.subscriptionCharge.create.mockResolvedValue({
      id: 'charge-q',
      reference: 'sub_q',
    });

    const view = await service.confirmUpgrade(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      QUOTE_ID,
      true,
      NOW,
    );

    expect(prisma.subscriptionQuote.update).not.toHaveBeenCalled();
    // Confirmar sin pagar no programa nada: `pendingPlanId` pertenece a la baja
    // que la sede agendó, no al ascenso que aún no ha cobrado.
    expect(tx.subscription.update).not.toHaveBeenCalled();
    expect(view.amountMinor).toBe('24193');
  });

  it('rechaza una cotización caducada', async () => {
    const { service, prisma, tx } = buildService();
    prisma.subscriptionQuote.findFirst.mockResolvedValue({
      ...quote,
      expiresAt: new Date(NOW.getTime() - 1),
    });

    await expect(
      service.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, NOW),
    ).rejects.toMatchObject({ code: 'QUOTE_EXPIRED' });
    expect(tx.subscriptionQuote.updateMany).toHaveBeenCalledWith({
      where: { id: QUOTE_ID, status: 'pending' },
      data: { status: 'expired' },
    });
  });

  it('confirmar minutos después no recalcula el importe con el reloj', async () => {
    const { service, prisma, tx } = buildService();
    prisma.subscriptionQuote.findFirst.mockResolvedValue({
      ...quote,
      expiresAt: new Date(NOW.getTime() + 30 * 60 * 1000),
    });
    tx.subscriptionCharge.create.mockResolvedValue({
      id: 'charge-q',
      reference: 'sub_q',
    });

    const view = await service.confirmUpgrade(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      QUOTE_ID,
      true,
      new Date(NOW.getTime() + 10 * 60 * 1000),
    );

    expect(view.amountMinor).toBe('24193');
  });
});

describe('SubscriptionsService — webhook', () => {
  it('pago confirmado activa el período y el plan', async () => {
    const { service, gateway, tx } = buildService();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw.mockResolvedValue([webhookRow()]);

    const result = await service.handleConfirmation({}, NOW);

    expect(tx.subscriptionPeriod.update).toHaveBeenCalledWith({
      where: { id: 'period-1' },
      data: { status: 'paid', paidAt: NOW },
    });
    expect(tx.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          planId: 'basic',
          status: 'active',
          currentPeriodStart: PERIOD_START,
          currentPeriodEnd: PERIOD_END,
          nextChargeAt: PERIOD_END,
          pausedAt: null,
        }),
      }),
    );
    expect(result).toMatchObject({
      chargeStatus: 'paid',
      subscriptionStatus: 'active',
      appliedPlanId: 'basic',
      alreadyProcessed: false,
    });
    // Solo un pago confirmado sincroniza `establishments.plan_id`.
    expect(tx.establishment.update).toHaveBeenCalledWith({
      where: { id: ESTABLISHMENT_ID },
      data: { planId: 'basic' },
    });
  });

  it('repetición de la misma transacción no procesa dos veces', async () => {
    const { service, gateway, tx } = buildService();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw.mockResolvedValue([
      webhookRow({ provider_transaction_id: 'tx-1', charge_status: 'paid', subscription_status: 'active' }),
    ]);

    const result = await service.handleConfirmation({}, NOW);

    expect(result.alreadyProcessed).toBe(true);
    expect(tx.subscriptionPeriod.update).not.toHaveBeenCalled();
    expect(tx.subscription.update).not.toHaveBeenCalled();
  });

  it('un cobro Pendiente se resuelve luego con Aceptada', async () => {
    const { service, gateway, tx } = buildService();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw.mockResolvedValue([
      webhookRow({
        charge_status: 'pending',
        provider_transaction_id: 'tx-1',
        subscription_status: 'pending_payment',
        plan_id: 'basic',
      }),
    ]);

    const result = await service.handleConfirmation({}, NOW);

    expect(tx.subscriptionPeriod.update).toHaveBeenCalledWith({
      where: { id: 'period-1' },
      data: { status: 'paid', paidAt: NOW },
    });
    expect(result).toMatchObject({
      chargeStatus: 'paid',
      subscriptionStatus: 'active',
      appliedPlanId: 'basic',
      alreadyProcessed: false,
    });
  });

  it('la transacción firmada debe ser la del cobro', async () => {
    const { service, gateway, tx } = buildService();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw.mockResolvedValue([
      webhookRow({ charge_provider_ref: 'ref-de-otra-factura' }),
    ]);

    await expect(service.handleConfirmation({}, NOW)).rejects.toMatchObject({
      code: 'SUBSCRIPTION_TRANSACTION_MISMATCH',
    });
    expect(tx.subscriptionCharge.update).not.toHaveBeenCalled();
    expect(tx.establishment.update).not.toHaveBeenCalled();
  });

  it('una transacción ya resuelta no cambia de estado', async () => {
    const { service, gateway, tx } = buildService();
    gateway.parseConfirmation.mockReturnValue(
      confirmation({ status: 'declined', rawStatus: 'Rechazada' }),
    );
    tx.$queryRaw.mockResolvedValue([
      webhookRow({ charge_status: 'paid', provider_transaction_id: 'tx-1' }),
    ]);

    await expect(service.handleConfirmation({}, NOW)).rejects.toMatchObject({
      code: 'SUBSCRIPTION_TRANSACTION_STATE_MISMATCH',
    });
    expect(tx.subscriptionPeriod.update).not.toHaveBeenCalled();
  });

  it('misma referencia con otra transacción es 409', async () => {
    const { service, gateway, tx } = buildService();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw.mockResolvedValue([webhookRow({ provider_transaction_id: 'tx-old' })]);

    await expect(service.handleConfirmation({}, NOW)).rejects.toMatchObject({
      code: 'SUBSCRIPTION_REFERENCE_REUSED',
    });
  });

  it('pendiente no es fallo: no pausa ni activa', async () => {
    const { service, gateway, tx } = buildService();
    gateway.parseConfirmation.mockReturnValue(
      confirmation({ status: 'pending', rawStatus: 'Pendiente' }),
    );
    tx.$queryRaw.mockResolvedValue([
      webhookRow({ subscription_status: 'active', plan_id: 'basic' }),
    ]);

    const result = await service.handleConfirmation({}, NOW);

    expect(tx.subscription.update).not.toHaveBeenCalled();
    // Un cobro pendiente no toca `establishments.plan_id`: la capacidad
    // contratada no se enciende hasta que el dinero está confirmado.
    expect(tx.establishment.update).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      chargeStatus: 'pending',
      subscriptionStatus: 'active',
      appliedPlanId: 'basic',
    });
  });

  it('un rechazo de renovación durante la gracia permite reintentar sin perder el plan', async () => {
    const { service, gateway, tx } = buildService();
    gateway.parseConfirmation.mockReturnValue(confirmation({ status: 'declined', rawStatus: 'Rechazada' }));
    tx.$queryRaw.mockResolvedValue([webhookRow({
      subscription_status: 'active', current_period_end: PERIOD_END, period_starts_at: PERIOD_END,
      period_ends_at: new Date('2027-02-01T00:00:00.000Z'),
    })]);
    const result = await service.handleConfirmation({}, new Date('2027-01-03T23:59:59Z'));
    expect(result).toMatchObject({ chargeStatus: 'declined', subscriptionStatus: 'active' });
    expect(tx.establishment.update).not.toHaveBeenCalled();
    expect(tx.subscriptionPeriod.update).toHaveBeenCalledWith({
      where: { id: 'period-1' }, data: { status: 'failed' },
    });
  });

  it('rechazo definitivo pausa y aplica límites Free', async () => {
    const { service, gateway, tx } = buildService();
    gateway.parseConfirmation.mockReturnValue(
      confirmation({ status: 'declined', rawStatus: 'Rechazada' }),
    );
    tx.$queryRaw.mockResolvedValue([
      webhookRow({ subscription_status: 'active', plan_id: 'basic' }),
    ]);

    const result = await service.handleConfirmation({}, NOW);

    expect(tx.subscriptionPeriod.update).toHaveBeenCalledWith({
      where: { id: 'period-1' },
      data: { status: 'failed' },
    });
    expect(tx.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'paused',
          lastFailureAt: NOW,
        }),
      }),
    );
    expect(tx.establishment.update).toHaveBeenCalledWith({
      where: { id: ESTABLISHMENT_ID },
      data: { planId: 'free' },
    });
    expect(result).toMatchObject({
      chargeStatus: 'declined',
      subscriptionStatus: 'paused',
      appliedPlanId: 'free',
    });
  });

  it('pago confirmado restaura una suscripción pausada', async () => {
    const { service, gateway, tx } = buildService();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw.mockResolvedValue([
      webhookRow({
        subscription_status: 'paused',
        plan_id: 'basic',
        paused_at: PERIOD_START,
      }),
    ]);

    const result = await service.handleConfirmation({}, NOW);

    expect(tx.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'active', pausedAt: null }),
      }),
    );
    // La recuperación vuelve a encender la capacidad del plan contratado.
    expect(tx.establishment.update).toHaveBeenCalledWith({
      where: { id: ESTABLISHMENT_ID },
      data: { planId: 'basic' },
    });
    expect(result.appliedPlanId).toBe('basic');
  });

  it('pago de la cotización aplica el plan nuevo', async () => {
    const { service, gateway, tx } = buildService();
    gateway.parseConfirmation.mockReturnValue(
      confirmation({ amountMinor: 24_193n }),
    );
    tx.$queryRaw.mockResolvedValue([
      webhookRow({
        period_id: null,
        period_starts_at: null,
        period_ends_at: null,
        quote_id: QUOTE_ID,
        to_plan_id: 'premium',
        amount_minor: 24_193n,
        subscription_status: 'active',
        plan_id: 'basic',
      }),
    ]);

    const result = await service.handleConfirmation({}, NOW);

    expect(tx.subscriptionQuote.update).toHaveBeenCalledWith({
      where: { id: QUOTE_ID },
      data: { status: 'confirmed', confirmedAt: NOW },
    });
    expect(tx.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ planId: 'premium', priceMinor: 99_900n }),
      }),
    );
    expect(tx.establishment.update).toHaveBeenCalledWith({
      where: { id: ESTABLISHMENT_ID },
      data: { planId: 'premium' },
    });
    expect(result).toMatchObject({
      appliedPlanId: 'premium',
      subscriptionStatus: 'active',
    });
  });

  it('la renovación aplica el plan comprado, no el vigente al recibir el webhook', async () => {
    const { service, gateway, tx } = buildService();
    gateway.parseConfirmation.mockReturnValue(
      confirmation({ amountMinor: 99_900n }),
    );
    tx.$queryRaw.mockResolvedValue([
      webhookRow({
        plan_id: 'basic',
        period_plan_id: 'premium',
        amount_minor: 99_900n,
        subscription_status: 'active',
      }),
    ]);

    const result = await service.handleConfirmation({}, NOW);

    expect(tx.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ planId: 'premium', priceMinor: 99_900n }),
      }),
    );
    expect(tx.establishment.update).toHaveBeenCalledWith({
      where: { id: ESTABLISHMENT_ID },
      data: { planId: 'premium' },
    });
    expect(result.appliedPlanId).toBe('premium');
  });

  it('importe que no concilia queda paid_unmatched sin activar', async () => {
    const { service, gateway, tx } = buildService();
    gateway.parseConfirmation.mockReturnValue(
      confirmation({ amountMinor: 1_000n }),
    );
    tx.$queryRaw.mockResolvedValue([webhookRow()]);

    const result = await service.handleConfirmation({}, NOW);

    expect(result.chargeStatus).toBe('paid_unmatched');
    expect(tx.subscription.update).not.toHaveBeenCalled();
  });

  it('404 si la referencia no es de suscripciones', async () => {
    const { service, gateway, tx } = buildService();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw.mockResolvedValue([]);

    await expect(service.handleConfirmation({}, NOW)).rejects.toMatchObject({
      code: 'SUBSCRIPTION_CHARGE_NOT_FOUND',
    });
  });
});

describe('SubscriptionsService — proceso diario', () => {
  function dueRow(overrides: Record<string, unknown> = {}) {
    return {
      id: SUBSCRIPTION_ID,
      establishmentId: ESTABLISHMENT_ID,
      planId: 'basic',
      periodicity: 'monthly',
      priceMinor: 49_900n,
      currency: CURRENCY,
      nextChargeAt: PERIOD_END,
      currentPeriodEnd: PERIOD_END,
      pendingPlanId: null,
      pendingPlanEffectiveAt: null,
      cancelAtPeriodEnd: false,
      autoRenew: true,
      autoChargeConsentAt: PERIOD_START,
      autoChargeRevokedAt: null,
      ...overrides,
    };
  }

  it('mantiene el acceso hasta las 168 horas y pausa sin abrir otro checkout', async () => {
    const limit = new Date('2027-01-08T00:00:00.000Z');
    // El reloj real del intento decide la gracia: el lote arranca un milisegundo
    // antes del límite y termina justo en el límite.
    let clockNow = new Date(limit.getTime() - 1);
    const { service, prisma, tx, gateway } = buildService(undefined, () => clockNow);
    prisma.subscription.findMany.mockResolvedValue([dueRow({ autoChargeConsentAt: null })]);
    const before = await service.runDailyBilling(clockNow);
    expect(before).toMatchObject({ paused: 0, withoutSession: 1 });
    expect(tx.establishment.update).not.toHaveBeenCalled();
    clockNow = limit;
    const simulation = await service.runDailyBilling(limit, { dryRun: true });
    expect(simulation.paused).toBe(1);
    expect(tx.subscription.updateMany).not.toHaveBeenCalled();
    const summary = await service.runDailyBilling(limit);
    expect(summary).toMatchObject({ paused: 1, charged: 0, errors: 0 });
    expect(tx.subscription.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: SUBSCRIPTION_ID, currentPeriodEnd: PERIOD_END, cancelAtPeriodEnd: false, status: 'active',
      }),
      data: { status: 'paused', pausedAt: limit },
    });
    expect(tx.establishment.update).toHaveBeenCalledWith({
      where: { id: ESTABLISHMENT_ID }, data: { planId: 'free' },
    });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('si el webhook ya renovó el período, la pausa pierde la carrera', async () => {
    const pauseAt = new Date('2027-01-08T00:00:00Z');
    const { service, prisma, tx } = buildService(undefined, () => pauseAt);
    prisma.subscription.findMany.mockResolvedValue([dueRow()]);
    tx.subscription.updateMany.mockResolvedValueOnce({ count: 0 });
    const summary = await service.runDailyBilling(pauseAt);
    expect(summary).toMatchObject({ paused: 0, skipped: 1 });
    expect(tx.establishment.update).not.toHaveBeenCalled();
    expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
  });

  it('sin consentimiento de cobro automático no abre sesión', async () => {
    const { service, prisma, gateway } = buildService();
    prisma.subscription.findMany.mockResolvedValue([
      dueRow({ autoChargeConsentAt: null }),
    ]);

    const summary = await service.runDailyBilling(NOW);

    expect(summary).toMatchObject({ evaluated: 1, withoutSession: 1, charged: 0 });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('con consentimiento crea un cobro automático del período', async () => {
    const { service, prisma, gateway } = buildService();
    prisma.subscription.findMany.mockResolvedValue([dueRow()]);

    const summary = await service.runDailyBilling(NOW);

    expect(gateway.createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(prisma.subscriptionCharge.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          periodId: 'period-1',
          attempt: 1,
          amountMinor: 49_900n,
        }),
      }),
    );
    expect(summary).toMatchObject({ evaluated: 1, charged: 1 });
  });

  it('idempotencia: si el período ya tiene cargo, no cobra otra vez', async () => {
    const { service, prisma, gateway } = buildService();
    prisma.subscription.findMany.mockResolvedValue([dueRow()]);
    prisma.subscriptionPeriod.findUnique.mockResolvedValue({ id: 'period-1' });
    prisma.subscriptionCharge.findFirst.mockResolvedValue({ id: CHARGE_ROW_ID });

    const summary = await service.runDailyBilling(NOW);

    expect(summary).toMatchObject({ evaluated: 1, skipped: 1, charged: 0 });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('concurrencia: dos ejecuciones no duplican el cobro del período', async () => {
    const { service, prisma } = buildService();
    prisma.subscription.findMany.mockResolvedValue([dueRow()]);
    prisma.subscriptionPeriod.findUnique.mockResolvedValue({ id: 'period-1' });
    prisma.subscriptionCharge.findFirst.mockResolvedValue(null);
    prisma.subscriptionCharge.create.mockRejectedValue({ code: 'P2002' });

    const summary = await service.runDailyBilling(NOW);

    expect(summary).toMatchObject({ evaluated: 1, skipped: 1, charged: 0 });
  });

  it('descenso a Free al vencer: expira sin cobrar', async () => {
    const { service, prisma, tx, gateway } = buildService();
    prisma.subscription.findMany.mockResolvedValue([
      dueRow({
        cancelAtPeriodEnd: true,
        pendingPlanId: 'free',
        pendingPlanEffectiveAt: PERIOD_END,
      }),
    ]);

    const summary = await service.runDailyBilling(NOW);

    // Vencimiento, evento y vuelta a Free en la misma transacción. El cambio de
    // estado es condicional a `active`, a la baja programada y al ciclo que se
    // leyó en el lote: dos ejecuciones solapadas no duplican ni el evento ni la
    // vuelta a Free, y una fila que ya no está en ese ciclo no se vence aquí.
    expect(tx.subscription.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: SUBSCRIPTION_ID,
        status: 'active',
        cancelAtPeriodEnd: true,
      }),
      data: expect.objectContaining({
        status: 'expired',
        nextChargeAt: null,
        pendingPlanId: null,
        pendingPlanEffectiveAt: null,
        autoRenew: false,
      }),
    });
    expect(tx.establishment.update).toHaveBeenCalledWith({
      where: { id: ESTABLISHMENT_ID },
      data: { planId: 'free' },
    });
    expect(prisma.subscription.update).not.toHaveBeenCalled();
    expect(prisma.establishment.update).not.toHaveBeenCalled();
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ expired: 1, charged: 0 });
  });

  it('pagina: no se queda con las mismas 100 vencidas cuando esperan acción externa', async () => {
    const { service, prisma } = buildService();
    const stuck = Array.from({ length: 100 }, (_, index) =>
      dueRow({ id: `sub-${index}`, autoChargeConsentAt: null }),
    );
    const trailing = dueRow({ id: 'sub-last', autoChargeConsentAt: null });
    prisma.subscription.findMany
      .mockResolvedValueOnce(stuck)
      .mockResolvedValueOnce([trailing]);

    const summary = await service.runDailyBilling(NOW);

    expect(summary).toMatchObject({ evaluated: 101, withoutSession: 101 });
    expect(prisma.subscription.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.subscription.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          status: SubscriptionStatus.active,
          nextChargeAt: { lte: NOW },
          OR: [
            { nextChargeAt: { gt: PERIOD_END } },
            { nextChargeAt: PERIOD_END, id: { gt: 'sub-99' } },
          ],
        },
        take: 100,
      }),
    );
    expect(prisma.subscription.findMany.mock.calls[1][0]).not.toHaveProperty(
      'cursor',
    );
  });

  it('una fila que vence como última de la página no deja el cursor en NULL', async () => {
    const { service, prisma } = buildService();
    const dueAt = new Date('2026-12-01T00:00:00.000Z');
    // La primera página la cierra la sede que el propio job expira: al terminar
    // la tanda su `next_charge_at` es NULL. La frontera de la página siguiente
    // tiene que ser el par leído (dueAt, id), no la fila actual.
    const page = Array.from({ length: 100 }, (_, index) =>
      dueRow({
        id: `sub-${String(index).padStart(3, '0')}`,
        autoChargeConsentAt: null,
        nextChargeAt: dueAt,
        currentPeriodEnd: dueAt,
        cancelAtPeriodEnd: index === 99,
      }),
    );
    const target = dueRow({
      id: 'sub-100',
      autoChargeConsentAt: null,
      nextChargeAt: new Date(dueAt.getTime() + 1),
      currentPeriodEnd: new Date(dueAt.getTime() + 1),
    });
    prisma.subscription.findMany
      .mockResolvedValueOnce(page)
      .mockResolvedValueOnce([target]);

    const summary = await service.runDailyBilling(NOW);

    expect(summary).toMatchObject({
      evaluated: 101,
      expired: 1,
      paused: 100,
    });
    expect(prisma.subscription.findMany.mock.calls[1][0]).toMatchObject({
      where: {
        OR: [
          { nextChargeAt: { gt: dueAt } },
          { nextChargeAt: dueAt, id: { gt: 'sub-099' } },
        ],
      },
    });
    expect(prisma.subscription.findMany.mock.calls[1][0]).not.toHaveProperty(
      'cursor',
    );
  });

  it('dry-run recorre y resume sin escribir nada', async () => {
    const { service, prisma, tx, gateway } = buildService();
    prisma.subscription.findMany.mockResolvedValue([
      dueRow(),
      dueRow({ id: 'sub-expire', cancelAtPeriodEnd: true }),
    ]);

    const summary = await service.runDailyBilling(NOW, { dryRun: true });

    expect(summary).toMatchObject({ evaluated: 2, charged: 1, expired: 1 });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
    expect(prisma.subscriptionPeriod.create).not.toHaveBeenCalled();
    expect(prisma.subscriptionCharge.create).not.toHaveBeenCalled();
    expect(prisma.subscriptionCharge.findFirst).not.toHaveBeenCalled();
    expect(prisma.subscriptionEvent.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.subscription.update).not.toHaveBeenCalled();
    expect(prisma.establishment.update).not.toHaveBeenCalled();
  });

  it('el siguiente período usa el plan programado', async () => {
    const { service, prisma } = buildService();
    prisma.subscription.findMany.mockResolvedValue([
      dueRow({
        pendingPlanId: 'premium',
        pendingPlanEffectiveAt: PERIOD_END,
      }),
    ]);

    await service.runDailyBilling(NOW);

    expect(prisma.subscriptionPeriod.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ amountMinor: 99_900n, planId: 'premium' }),
      select: { id: true },
    });
    expect(prisma.subscriptionCharge.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ amountMinor: 99_900n }),
      }),
    );
  });
});
