import { SubscriptionStatus } from '@prisma/client';
import type { AppConfigService } from '@/config/app-config.service';
import type { PaymentGateway } from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
import { SubscriptionPaymentsService } from './subscriptions-payments.service';

/**
 * Regresiones de la revisión #80 sobre la recontratación de una suscripción
 * vencida:
 *
 *  - Si el gateway abre la sesión pero falla la transacción local (período,
 *    cargo o evento), la reclamación se devuelve igual que ante un fallo del
 *    gateway, preservando el error original.
 *  - La devolución es condicional al estado y a la versión de la fila: no pisa
 *    un cambio concurrente ni un pago ya confirmado.
 *  - La instantánea restaura todos los campos que la reclamación modifica,
 *    incluidas las fechas del ciclo y `cancelAtPeriodEnd`.
 *
 * El comportamiento contra PostgreSQL real (incluida la carrera y el reintento)
 * se verifica en `scripts/verify-subscription-recontract-retry.ts`.
 */

const ESTABLISHMENT_ID = '7c9e2a10-3b4d-4f6a-8e1c-2d3f4a5b6c7d';
const SUBSCRIPTION_ID = '0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b';
const ACTOR_ID = '9d1c3b2a-5e4f-4a6b-8c7d-1e2f3a4b5c6d';
const NOW = new Date('2027-01-20T00:00:00.000Z');
const OLD_CYCLE_START = new Date('2026-12-01T00:00:00.000Z');
const OLD_CYCLE_END = new Date('2027-01-01T00:00:00.000Z');
const OLD_PENDING_EFFECTIVE_AT = new Date('2027-01-05T00:00:00.000Z');
const CLAIMED_UPDATED_AT = new Date('2027-01-20T00:00:01.000Z');

type Row = Record<string, unknown>;

function expiredRow(overrides: Row = {}): Row {
  return {
    id: SUBSCRIPTION_ID,
    establishmentId: ESTABLISHMENT_ID,
    planId: 'basic',
    status: SubscriptionStatus.expired,
    periodicity: 'monthly',
    priceMinor: 49_900n,
    currency: 'COP',
    currentPeriodStart: OLD_CYCLE_START,
    currentPeriodEnd: OLD_CYCLE_END,
    nextChargeAt: OLD_CYCLE_END,
    autoRenew: false,
    cancelAtPeriodEnd: true,
    pendingPlanId: 'premium',
    pendingPlanEffectiveAt: OLD_PENDING_EFFECTIVE_AT,
    pausedAt: OLD_CYCLE_END,
    lastFailureAt: OLD_CYCLE_END,
    createdAt: OLD_CYCLE_START,
    updatedAt: CLAIMED_UPDATED_AT,
    ...overrides,
  };
}

/** What the claim clears and the release has to put back exactly. */
const RESTORED_CONTRACT = {
  planId: 'basic',
  periodicity: 'monthly',
  priceMinor: 49_900n,
  currency: 'COP',
  currentPeriodStart: OLD_CYCLE_START,
  currentPeriodEnd: OLD_CYCLE_END,
  nextChargeAt: OLD_CYCLE_END,
  autoRenew: false,
  cancelAtPeriodEnd: true,
  pendingPlanId: 'premium',
  pendingPlanEffectiveAt: OLD_PENDING_EFFECTIVE_AT,
  pausedAt: OLD_CYCLE_END,
  lastFailureAt: OLD_CYCLE_END,
  status: SubscriptionStatus.expired,
};

interface Harness {
  service: SubscriptionPaymentsService;
  prisma: {
    subscription: {
      findUnique: jest.Mock;
      updateManyAndReturn: jest.Mock;
      updateMany: jest.Mock;
    };
    $transaction: jest.Mock;
  };
  tx: {
    subscription: { create: jest.Mock; updateMany: jest.Mock };
    subscriptionPeriod: { create: jest.Mock; updateMany: jest.Mock };
    subscriptionCharge: { create: jest.Mock };
    subscriptionEvent: { create: jest.Mock };
  };
  gateway: { createCheckoutSession: jest.Mock };
}

function buildHarness(row: Row = expiredRow()): Harness {
  const tx: Harness['tx'] = {
    subscription: {
      create: jest.fn().mockResolvedValue({ id: SUBSCRIPTION_ID }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    subscriptionPeriod: {
      create: jest.fn().mockResolvedValue({ id: 'period-new' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    subscriptionCharge: {
      create: jest.fn().mockResolvedValue({ id: 'charge-new', reference: 'sub_ref' }),
    },
    subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
  };

  const prisma: Harness['prisma'] = {
    subscription: {
      findUnique: jest.fn().mockResolvedValue(row),
      updateManyAndReturn: jest.fn().mockResolvedValue([{ updatedAt: CLAIMED_UPDATED_AT }]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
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

  return { service, prisma, tx, gateway };
}

function start(harness: Harness, planId = 'premium', periodicity: 'monthly' | 'yearly' = 'yearly') {
  return harness.service.start(
    ESTABLISHMENT_ID,
    ACTOR_ID,
    { planId, periodicity },
    NOW,
  );
}

describe('Recontratación vencida — fallo local después de abrir la sesión', () => {
  it('devuelve la reclamación y conserva el error de la transacción', async () => {
    const harness = buildHarness();
    const original = new Error('period insert failed');
    harness.prisma.$transaction.mockRejectedValue(original);

    await expect(start(harness)).rejects.toBe(original);

    expect(harness.gateway.createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(harness.tx.subscriptionPeriod.create).not.toHaveBeenCalled();
  });

  it('también la devuelve si falla el evento dentro de la transacción', async () => {
    const harness = buildHarness();
    const original = new Error('outbox down');
    harness.tx.subscriptionEvent.create.mockRejectedValue(original);

    await expect(start(harness)).rejects.toBe(original);

    // El período y el cargo se intentaron, pero la transacción no confirmó.
    expect(harness.tx.subscriptionPeriod.create).toHaveBeenCalledTimes(1);
    expect(harness.tx.subscriptionCharge.create).toHaveBeenCalledTimes(1);
    expect(harness.prisma.subscription.updateMany).toHaveBeenCalledTimes(1);
  });

  it('libera solo la fila pendiente y en la versión que reclamó', async () => {
    const harness = buildHarness();
    harness.prisma.$transaction.mockRejectedValue(new Error('period insert failed'));

    await expect(start(harness)).rejects.toThrow('period insert failed');

    expect(harness.prisma.subscription.updateMany).toHaveBeenCalledWith({
      where: {
        id: SUBSCRIPTION_ID,
        status: SubscriptionStatus.pending_payment,
        updatedAt: CLAIMED_UPDATED_AT,
      },
      data: RESTORED_CONTRACT,
    });
  });

  it('restaura todas las fechas y banderas que borra la reclamación', async () => {
    const harness = buildHarness();
    harness.gateway.createCheckoutSession.mockRejectedValue(new Error('gateway down'));

    await expect(start(harness)).rejects.toThrow('gateway down');

    const release = harness.prisma.subscription.updateMany.mock.calls[0][0] as {
      data: Row;
    };
    expect(release.data).toEqual(RESTORED_CONTRACT);
    expect(release.data.currentPeriodStart).toEqual(OLD_CYCLE_START);
    expect(release.data.currentPeriodEnd).toEqual(OLD_CYCLE_END);
    expect(release.data.cancelAtPeriodEnd).toBe(true);
  });

  it('un cambio concurrente o un pago confirmado no se sobrescribe', async () => {
    const harness = buildHarness();
    // El pago se confirmó (o la fila cambió) antes de la compensación: la
    // actualización condicional no encuentra su versión.
    harness.prisma.subscription.updateMany.mockResolvedValue({ count: 0 });
    const original = new Error('period insert failed');
    harness.prisma.$transaction.mockRejectedValue(original);

    await expect(start(harness)).rejects.toBe(original);

    expect(harness.prisma.subscription.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: SubscriptionStatus.pending_payment,
          updatedAt: CLAIMED_UPDATED_AT,
        }),
      }),
    );
  });

  it('tras la devolución, la sede puede reintentar el alta', async () => {
    const harness = buildHarness();
    harness.prisma.$transaction.mockRejectedValue(new Error('period insert failed'));

    await expect(start(harness)).rejects.toThrow('period insert failed');
    expect(harness.prisma.subscription.updateMany).toHaveBeenCalledTimes(1);

    // Segundo intento sobre la fila ya devuelta: la reclamación vuelve a
    // entrar y esta vez la transacción confirma.
    const restoredAt = new Date('2027-01-20T00:05:00.000Z');
    harness.prisma.subscription.findUnique.mockResolvedValue(
      expiredRow({ updatedAt: restoredAt }),
    );
    harness.prisma.subscription.updateManyAndReturn.mockResolvedValue([
      { updatedAt: new Date('2027-01-20T00:05:01.000Z') },
    ]);
    harness.prisma.$transaction.mockImplementation(
      async (callback: (client: unknown) => unknown) => callback(harness.tx),
    );

    const view = await start(harness);

    expect(view).toMatchObject({
      subscriptionId: SUBSCRIPTION_ID,
      amountMinor: '959040',
    });
    expect(harness.prisma.subscription.updateManyAndReturn).toHaveBeenCalledTimes(2);
    expect(harness.tx.subscriptionPeriod.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ planId: 'premium', startsAt: NOW }),
      }),
    );
    expect(harness.tx.subscriptionCharge.create).toHaveBeenCalledTimes(1);
  });
});
