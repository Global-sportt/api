import {
  SubscriptionConsentType,
  SubscriptionStatus,
} from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService } from '@/config/app-config.service';
import type {
  PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  SubscriptionConsentService,
} from '@/modules/subscriptions/subscriptions-consents.service';
import {
  SubscriptionPaymentsService,
} from '@/modules/subscriptions/subscriptions-payments.service';

/**
 * Regresiones de la revisión #80: consentimientos y auditoría en la misma
 * transacción, concesión idempotente y revocación efectiva, más los eventos de
 * alta y sesión de pago dentro de la transacción que escribe el cambio local.
 *
 * La carrera real (índice único parcial y 23505 de PostgreSQL) se prueba contra
 * PostgreSQL en `scripts/verify-subscription-consent-integrity.ts`; aquí se fija
 * el contrato observable: qué se escribe, dónde y qué responde cada camino.
 */

const ESTABLISHMENT_ID = '7c9e2a10-3b4d-4f6a-8e1c-2d3f4a5b6c7d';
const SUBSCRIPTION_ID = '0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b';
const ACTOR_ID = '9d1c3b2a-5e4f-4a6b-8c7d-1e2f3a4b5c6d';
const NOW = new Date('2027-01-20T00:00:00.000Z');
const EARLIER = new Date('2027-01-10T00:00:00.000Z');
const PERIOD_START = new Date('2027-01-01T00:00:00.000Z');
const PERIOD_END = new Date('2027-02-01T00:00:00.000Z');

type Row = Record<string, unknown>;

function subscriptionRow(overrides: Row = {}): Row {
  return {
    id: SUBSCRIPTION_ID,
    establishmentId: ESTABLISHMENT_ID,
    planId: 'basic',
    status: SubscriptionStatus.pending_payment,
    periodicity: 'monthly',
    priceMinor: 49_900n,
    currency: 'COP',
    currentPeriodStart: null,
    currentPeriodEnd: null,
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

function activeConsent(
  type: SubscriptionConsentType,
  grantedAt: Date = NOW,
): Row {
  return { id: `consent-${type}`, type, grantedAt, revokedAt: null };
}

function uniqueViolation(): Error & { code: string } {
  return Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
}

interface ConsentMocks {
  prisma: {
    subscription: { findUnique: jest.Mock; update: jest.Mock };
    subscriptionConsent: { create: jest.Mock; findFirst: jest.Mock };
    subscriptionEvent: { create: jest.Mock };
    $transaction: jest.Mock;
  };
  tx: {
    subscription: { update: jest.Mock; updateMany: jest.Mock; findUniqueOrThrow: jest.Mock };
    subscriptionConsent: { create: jest.Mock; updateMany: jest.Mock };
    subscriptionEvent: { create: jest.Mock };
  };
}

function buildConsentHarness(row: Row = subscriptionRow()): {
  service: SubscriptionConsentService;
  mocks: ConsentMocks;
} {
  const tx: ConsentMocks['tx'] = {
    subscription: {
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn(async () => row),
    },
    subscriptionConsent: {
      create: jest.fn(async ({ data }: { data: Row }) => ({
        id: 'consent-new',
        revokedAt: null,
        ...data,
      })),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
  };

  const prisma: ConsentMocks['prisma'] = {
    subscription: {
      findUnique: jest.fn().mockResolvedValue(row),
      update: jest.fn(),
    },
    subscriptionConsent: {
      create: jest.fn(),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(async (callback: (client: unknown) => unknown) =>
      callback(tx),
    ),
  };

  const logger = { raw: { info: jest.fn(), warn: jest.fn() } };
  const service = new SubscriptionConsentService(
    prisma as unknown as PrismaService,
    logger as unknown as AppLogger,
  );

  return { service, mocks: { prisma, tx } };
}

interface PaymentsMocks {
  prisma: {
    subscription: {
      findUnique: jest.Mock;
      updateMany: jest.Mock;
    };
    subscriptionPeriod: { findFirst: jest.Mock };
    subscriptionCharge: { findFirst: jest.Mock; create: jest.Mock };
    subscriptionEvent: { create: jest.Mock };
    $transaction: jest.Mock;
  };
  tx: {
    $queryRaw: jest.Mock;
    subscription: { create: jest.Mock };
    subscriptionPeriod: { create: jest.Mock; updateMany: jest.Mock };
    subscriptionCharge: { create: jest.Mock; updateMany: jest.Mock };
    subscriptionEvent: { create: jest.Mock };
  };
  gateway: { createCheckoutSession: jest.Mock };
}

function buildPaymentsHarness(row: Row | null = null): {
  service: SubscriptionPaymentsService;
  mocks: PaymentsMocks;
} {
  const tx: PaymentsMocks['tx'] = {
    $queryRaw: jest.fn((sql: TemplateStringsArray) =>
      sql[0].includes('subscription_transfer_reports') ? [] : [{ id: 'period-1' }]),
    subscription: {
      create: jest.fn().mockResolvedValue({ id: SUBSCRIPTION_ID }),
    },
    subscriptionPeriod: {
      create: jest.fn().mockResolvedValue({ id: 'period-1' }),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    subscriptionCharge: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest
        .fn()
        .mockResolvedValue({ id: 'charge-new', reference: 'sub_ref_new' }),
    },
    subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
  };

  const prisma: PaymentsMocks['prisma'] = {
    subscription: {
      findUnique: jest.fn().mockResolvedValue(row),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    subscriptionPeriod: { findFirst: jest.fn().mockResolvedValue(null) },
    subscriptionCharge: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
    },
    subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(async (callback: (client: unknown) => unknown) =>
      callback(tx),
    ),
  };

  const config = {
    davipayConfig: {
      baseUrl: 'https://gateway.test',
      checkoutScriptUrl: 'https://gateway.test/checkout.js',
      publicKey: 'pub',
      privateKey: 'priv',
      customerId: 'customer',
      pKey: 'pkey',
      testMode: true,
      rejectInternational: true,
      internationalSurchargeRate: 0.008,
    },
    apiPublicUrl: 'http://localhost:3000/api/v1',
    env: { WEB_APP_URL: 'http://localhost:5173' },
  };
  const gateway = {
    createCheckoutSession: jest.fn().mockResolvedValue({
      sessionId: 'sess-1',
      checkoutScriptUrl: 'https://gateway.test/checkout.js',
      testMode: true,
    }),
  };

  const service = new SubscriptionPaymentsService(
    prisma as unknown as PrismaService,
    config as unknown as AppConfigService,
    gateway as unknown as PaymentGateway,
  );

  return { service, mocks: { prisma, tx, gateway } };
}

describe('Consentimientos de datos — una sola escritura, con auditoría', () => {
  it('conceder dos veces devuelve el vigente sin escribir ni auditar', async () => {
    const { service, mocks } = buildConsentHarness(
      subscriptionRow({ consents: [activeConsent(SubscriptionConsentType.stored_reference, EARLIER)] }),
    );

    const view = await service.grantConsent(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      SubscriptionConsentType.stored_reference,
      NOW,
    );

    expect(view).toEqual({
      granted: true,
      grantedAt: EARLIER.toISOString(),
      revokedAt: null,
    });
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
    expect(mocks.tx.subscriptionConsent.create).not.toHaveBeenCalled();
    expect(mocks.prisma.subscriptionEvent.create).not.toHaveBeenCalled();
  });

  it('la concesión y su evento se escriben en la misma transacción', async () => {
    const { service, mocks } = buildConsentHarness();

    const view = await service.grantConsent(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      SubscriptionConsentType.stored_reference,
      NOW,
    );

    expect(view).toEqual({
      granted: true,
      grantedAt: NOW.toISOString(),
      revokedAt: null,
    });
    expect(mocks.tx.subscriptionConsent.create).toHaveBeenCalledWith({
      data: {
        subscriptionId: SUBSCRIPTION_ID,
        type: SubscriptionConsentType.stored_reference,
        grantedByUserId: ACTOR_ID,
        grantedAt: NOW,
      },
    });
    expect(mocks.tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subscriptionId: SUBSCRIPTION_ID,
        type: 'consent_granted',
        actorUserId: ACTOR_ID,
      }),
    });
    // Fuera de la transacción no se escribe nada: ni la fila ni el evento.
    expect(mocks.prisma.subscriptionConsent.create).not.toHaveBeenCalled();
    expect(mocks.prisma.subscriptionEvent.create).not.toHaveBeenCalled();
  });

  it('si otra petición gana la carrera, responde su consentimiento sin segundo evento', async () => {
    const { service, mocks } = buildConsentHarness();
    mocks.tx.subscriptionConsent.create.mockRejectedValue(uniqueViolation());
    mocks.prisma.subscriptionConsent.findFirst.mockResolvedValue(
      activeConsent(SubscriptionConsentType.stored_reference, NOW),
    );

    const view = await service.grantConsent(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      SubscriptionConsentType.stored_reference,
      NOW,
    );

    expect(view.grantedAt).toBe(NOW.toISOString());
    // El perdedor relee fuera de su transacción abortada.
    expect(mocks.prisma.subscriptionConsent.findFirst).toHaveBeenCalledWith({
      where: {
        subscriptionId: SUBSCRIPTION_ID,
        type: SubscriptionConsentType.stored_reference,
        revokedAt: null,
      },
      orderBy: { grantedAt: 'desc' },
      select: { id: true, type: true, grantedAt: true, revokedAt: true },
    });
    expect(mocks.prisma.subscriptionEvent.create).not.toHaveBeenCalled();
  });

  it('una violación única sin fila vigente no se disfraza de éxito', async () => {
    const { service, mocks } = buildConsentHarness();
    mocks.tx.subscriptionConsent.create.mockRejectedValue(uniqueViolation());

    await expect(
      service.grantConsent(
        ESTABLISHMENT_ID,
        ACTOR_ID,
        SubscriptionConsentType.masked_card_data,
        NOW,
      ),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('revocar borra el dato protegido y audita en la misma transacción', async () => {
    const { service, mocks } = buildConsentHarness(
      subscriptionRow({
        maskedCard: '**** 1234',
        consents: [activeConsent(SubscriptionConsentType.masked_card_data, EARLIER)],
      }),
    );

    const view = await service.revokeConsent(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      SubscriptionConsentType.masked_card_data,
      NOW,
    );

    expect(view).toEqual({
      granted: false,
      grantedAt: EARLIER.toISOString(),
      revokedAt: NOW.toISOString(),
    });
    expect(mocks.tx.subscriptionConsent.updateMany).toHaveBeenCalledWith({
      where: { id: 'consent-masked_card_data', revokedAt: null },
      data: { revokedAt: NOW, revokedByUserId: ACTOR_ID },
    });
    expect(mocks.tx.subscription.update).toHaveBeenCalledWith({
      where: { id: SUBSCRIPTION_ID },
      data: { maskedCard: null },
    });
    expect(mocks.tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'consent_revoked' }),
    });
  });

  it('una revocación que pierde la carrera no borra ni audita dos veces', async () => {
    const { service, mocks } = buildConsentHarness(
      subscriptionRow({
        consents: [activeConsent(SubscriptionConsentType.stored_reference, EARLIER)],
      }),
    );
    mocks.tx.subscriptionConsent.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.revokeConsent(
        ESTABLISHMENT_ID,
        ACTOR_ID,
        SubscriptionConsentType.stored_reference,
        NOW,
      ),
    ).rejects.toMatchObject({ status: 404, code: 'CONSENT_NOT_GRANTED' });

    expect(mocks.tx.subscription.update).not.toHaveBeenCalled();
    expect(mocks.tx.subscriptionEvent.create).not.toHaveBeenCalled();
  });
});

describe('Consentimiento de cobro automático — condicional y auditado', () => {
  it('conceder escribe y audita en la misma transacción', async () => {
    const { service, mocks } = buildConsentHarness();
    mocks.tx.subscription.findUniqueOrThrow.mockResolvedValue(
      subscriptionRow({ autoChargeConsentAt: NOW }),
    );

    const view = await service.grantAutoChargeConsent(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      NOW,
    );

    expect(view.autoChargeConsent.granted).toBe(true);
    expect(mocks.tx.subscription.updateMany).toHaveBeenCalledWith({
      where: {
        id: SUBSCRIPTION_ID,
        OR: [
          { autoChargeConsentAt: null },
          { autoChargeRevokedAt: { not: null } },
        ],
      },
      data: { autoChargeConsentAt: NOW, autoChargeRevokedAt: null },
    });
    expect(mocks.tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'auto_charge_consent_granted' }),
    });
  });

  it('una concesión simultánea que pierde la carrera no duplica el evento', async () => {
    const { service, mocks } = buildConsentHarness();
    mocks.tx.subscription.updateMany.mockResolvedValue({ count: 0 });
    mocks.tx.subscription.findUniqueOrThrow.mockResolvedValue(
      subscriptionRow({ autoChargeConsentAt: EARLIER }),
    );

    const view = await service.grantAutoChargeConsent(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      NOW,
    );

    expect(view.autoChargeConsent.grantedAt).toBe(EARLIER.toISOString());
    expect(mocks.tx.subscriptionEvent.create).not.toHaveBeenCalled();
  });

  it('revocar dos veces mueve la fecha y el evento una sola vez', async () => {
    const { service, mocks } = buildConsentHarness(
      subscriptionRow({ autoChargeConsentAt: EARLIER }),
    );
    mocks.tx.subscription.updateMany.mockResolvedValue({ count: 0 });
    mocks.tx.subscription.findUniqueOrThrow.mockResolvedValue(
      subscriptionRow({
        autoChargeConsentAt: EARLIER,
        autoChargeRevokedAt: NOW,
      }),
    );

    const view = await service.revokeAutoChargeConsent(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      NOW,
    );

    expect(view.autoChargeConsent.granted).toBe(false);
    expect(mocks.tx.subscriptionEvent.create).not.toHaveBeenCalled();
  });
});

describe('Alta de contrato — evento en la misma transacción', () => {
  it('escribe subscription_started con el contrato y abre la pasarela antes', async () => {
    const { service, mocks } = buildPaymentsHarness(null);

    const view = await service.start(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      { planId: 'basic', periodicity: 'monthly' },
      NOW,
    );

    expect(view).toMatchObject({
      subscriptionId: SUBSCRIPTION_ID,
      amountMinor: '49900',
      checkout: { sessionId: 'sess-1' },
    });
    expect(mocks.tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subscriptionId: SUBSCRIPTION_ID,
        type: 'subscription_started',
        actorUserId: ACTOR_ID,
        metadata: expect.objectContaining({
          planId: 'basic',
          periodicity: 'monthly',
        }),
      }),
    });
    // La pasarela queda fuera de la transacción.
    expect(
      mocks.gateway.createCheckoutSession.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.prisma.$transaction.mock.invocationCallOrder[0]);
    expect(mocks.prisma.subscriptionEvent.create).not.toHaveBeenCalled();
  });

  it('si el evento no se puede escribir, el alta entera se revierte', async () => {
    const { service, mocks } = buildPaymentsHarness(null);
    mocks.tx.subscriptionEvent.create.mockRejectedValue(new Error('outbox down'));

    await expect(
      service.start(
        ESTABLISHMENT_ID,
        ACTOR_ID,
        { planId: 'basic', periodicity: 'monthly' },
        NOW,
      ),
    ).rejects.toThrow('outbox down');

    expect(mocks.prisma.subscriptionEvent.create).not.toHaveBeenCalled();
  });
});

describe('Sesión de pago — cargo y evento juntos', () => {
  function activeRow(): Row {
    return subscriptionRow({
      status: SubscriptionStatus.active,
      currentPeriodStart: PERIOD_START,
      currentPeriodEnd: PERIOD_END,
    });
  }

  it('abre el intento con su evento dentro de la transacción', async () => {
    const { service, mocks } = buildPaymentsHarness(activeRow());
    mocks.prisma.subscriptionPeriod.findFirst.mockResolvedValue({
      id: 'period-1',
      amountMinor: 49_900n,
      currency: 'COP',
      startsAt: PERIOD_START,
    });
    mocks.prisma.subscriptionCharge.findFirst.mockResolvedValue({
      id: 'charge-old',
      reference: 'sub_old',
      status: 'declined',
      attempt: 1,
      checkoutSessionId: 'sess-old',
    });

    const view = await service.createPaymentSession(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      NOW,
    );

    expect(view.chargeId).toBe('charge-new');
    expect(mocks.tx.subscriptionCharge.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ attempt: 2, periodId: 'period-1' }),
      }),
    );
    expect(mocks.tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'payment_session_created',
        metadata: expect.objectContaining({ attempt: 2, periodId: 'period-1' }),
      }),
    });
    expect(
      mocks.gateway.createCheckoutSession.mock.invocationCallOrder[0],
     ).toBeGreaterThan(mocks.prisma.$transaction.mock.invocationCallOrder[0]);
    expect(mocks.prisma.subscriptionCharge.create).not.toHaveBeenCalled();
    expect(mocks.prisma.subscriptionEvent.create).not.toHaveBeenCalled();
  });

  it('un intento simultáneo pierde la reserva sin llamar al proveedor ni duplicar el evento', async () => {
    const { service, mocks } = buildPaymentsHarness(activeRow());
    mocks.prisma.subscriptionPeriod.findFirst.mockResolvedValue({
      id: 'period-1',
      amountMinor: 49_900n,
      currency: 'COP',
      startsAt: PERIOD_START,
    });
    mocks.prisma.subscriptionCharge.findFirst.mockResolvedValueOnce({
      id: 'charge-old',
      reference: 'sub_old',
      status: 'declined',
      attempt: 1,
      checkoutSessionId: 'sess-old',
    });
    mocks.tx.subscriptionCharge.create.mockRejectedValue(uniqueViolation());
    mocks.prisma.subscriptionCharge.findFirst.mockResolvedValue({
      id: 'charge-raced',
      reference: 'sub_raced',
      checkoutSessionId: 'sess-raced',
    });

    await expect(service.createPaymentSession(ESTABLISHMENT_ID, ACTOR_ID, NOW))
      .rejects.toMatchObject({ code: 'SUBSCRIPTION_PAYMENT_IN_PROGRESS' });
    expect(mocks.gateway.createCheckoutSession).not.toHaveBeenCalled();
    expect(mocks.prisma.subscriptionEvent.create).not.toHaveBeenCalled();
    expect(mocks.tx.subscriptionEvent.create).not.toHaveBeenCalled();
  });
});
