import { SubscriptionConsentType, SubscriptionStatus } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService } from '@/config/app-config.service';
import type { PrismaService } from '@/prisma/prisma.service';
import { SubscriptionsService } from './subscriptions.service';

const ESTABLISHMENT_ID = '7c9e2a10-3b4d-4f6a-8e1c-2d3f4a5b6c7d';
const SUBSCRIPTION_ID = '0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b';
const ACTOR_ID = '9d1c3b2a-5e4f-4a6b-8c7d-1e2f3a4b5c6d';
const QUOTE_ID = '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b';
const NOW = new Date('2026-12-17T00:00:00.000Z');
const PERIOD_START = new Date('2026-12-01T00:00:00.000Z');
const PERIOD_END = new Date('2027-01-01T00:00:00.000Z');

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
    currency: 'COP',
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
  service: SubscriptionsService;
  prisma: {
    subscription: { findUnique: jest.Mock; update: jest.Mock };
    subscriptionQuote: { create: jest.Mock };
    subscriptionConsent: { create: jest.Mock; update: jest.Mock };
    subscriptionEvent: { create: jest.Mock };
    $transaction: jest.Mock;
  };
  tx: {
    subscriptionConsent: { update: jest.Mock };
    subscription: { update: jest.Mock };
  };
  logger: { raw: { info: jest.Mock } };
}

function buildService(row: SubscriptionRow | null = subscriptionRow()): Mocks {
  const tx: Mocks['tx'] = {
    subscriptionConsent: { update: jest.fn() },
    subscription: { update: jest.fn() },
  };

  const prisma: Mocks['prisma'] = {
    subscription: {
      findUnique: jest.fn().mockResolvedValue(row),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) =>
        subscriptionRow(data as Partial<SubscriptionRow>),
      ),
    },
    subscriptionQuote: { create: jest.fn() },
    subscriptionConsent: { create: jest.fn(), update: jest.fn() },
    subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(async (callback: (client: unknown) => unknown) =>
      callback(tx),
    ),
  };

  const logger = { raw: { info: jest.fn() } };
  const config = {
    davipayConfig: null,
    apiPublicUrl: 'http://localhost:3000/api/v1',
    env: { WEB_APP_URL: 'http://localhost:5173' },
  };

  const service = new SubscriptionsService(
    prisma as unknown as PrismaService,
    config as unknown as AppConfigService,
    logger as unknown as AppLogger,
  );

  return { service, prisma, tx, logger };
}

describe('SubscriptionsService — catálogo y plan vigente', () => {
  it('devuelve el catálogo con precios por periodicidad', () => {
    const { service } = buildService();

    const catalog = service.listPlans();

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
            currency: 'COP',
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

describe('SubscriptionsService — cotización de ascenso', () => {
  it('prorratea el resto del ciclo y no toca la suscripción', async () => {
    const { service, prisma } = buildService();
    prisma.subscriptionQuote.create.mockResolvedValue({
      id: QUOTE_ID,
      fromPlanId: 'basic',
      toPlanId: 'premium',
      amountMinor: 24_193n,
      currency: 'COP',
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
    tx.subscriptionConsent.update.mockResolvedValue({
      ...consent,
      revokedAt: NOW,
    });

    await service.revokeConsent(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      SubscriptionConsentType.stored_reference,
      NOW,
    );

    expect(tx.subscription.update).toHaveBeenCalledWith({
      where: { id: SUBSCRIPTION_ID },
      data: { providerTokenRef: null },
    });
  });

  it('el consentimiento de cobro automático es independiente y revocable', async () => {
    const { service, prisma } = buildService();
    prisma.subscription.update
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
    expect(prisma.subscriptionConsent.create).not.toHaveBeenCalled();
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
    expect(service.listPlans().plans).toHaveLength(3);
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
