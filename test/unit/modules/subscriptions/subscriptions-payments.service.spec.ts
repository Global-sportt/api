import {
  SubscriptionChargeStatus,
  SubscriptionPeriodStatus,
  SubscriptionStatus,
} from '@prisma/client';
import type { AppConfigService } from '@/config/app-config.service';
import type {
  PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  DAILY_RESERVATION_LEASE_MS,
} from '@/modules/subscriptions/subscriptions-daily-attempt';
import {
  SubscriptionPaymentsService,
} from '@/modules/subscriptions/subscriptions-payments.service';
import { lockQuery, periodLockRow } from './mocks/payment-reservation.mock';

/**
 * Regresiones de la revisión #80 sobre la carrera entre la reclamación de una
 * suscripción vencida y la publicación del período nuevo, y sobre la
 * recuperación manual de un intento de cobro abandonado:
 *
 *  - `createReopenedContract` verifica la reclamación por CAS *dentro* de la
 *    transacción que publica el período: el dueño vencido de una reclamación
 *    retomada no publica un segundo período.
 *  - `claimAbandonedStart` retoma la reclamación en una transacción con la fila
 *    bloqueada, comparando la marca y la versión leídas.
 *  - `createPaymentSession` responde 409 a un intento pendiente sin sesión
 *    fresco y recupera el abandonado con la misma referencia, sin mirar el
 *    consentimiento automático y con un solo ganador.
 *
 * La carrera contra PostgreSQL real se verifica en
 * `scripts/verify-subscription-recontract-retry.ts`.
 */

const ESTABLISHMENT_ID = '7c9e2a10-3b4d-4f6a-8e1c-2d3f4a5b6c7d';
const SUBSCRIPTION_ID = '0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b';
const PERIOD_ID = '2a4c6e80-1b3d-4f5a-8c7e-9d0b1a2c3e4f';
const CHARGE_ID = '3b5d7f91-2c4e-4a6b-9d8f-0e1c2b3d4f5a';
const ACTOR_ID = '9d1c3b2a-5e4f-4a6b-8c7d-1e2f3a4b5c6d';
const NOW = new Date('2027-01-20T00:00:00.000Z');
const CLAIMED_UPDATED_AT = new Date('2027-01-20T00:00:00.400Z');
const TAKEN_OVER_AT = new Date('2027-01-19T23:58:00.000Z');
const STALE_CLAIM_AT = new Date('2027-01-19T23:50:00.000Z');
const PERIOD_START = new Date('2026-12-01T00:00:00.000Z');
const PERIOD_END = new Date('2027-01-01T00:00:00.000Z');

type Row = Record<string, unknown>;

const EXPIRED_SELECT: Row = {
  id: SUBSCRIPTION_ID,
  establishmentId: ESTABLISHMENT_ID,
  status: SubscriptionStatus.expired,
  planId: 'basic',
  periodicity: 'monthly',
  priceMinor: 49_900n,
  currency: 'COP',
  currentPeriodStart: PERIOD_START,
  currentPeriodEnd: PERIOD_END,
  nextChargeAt: PERIOD_END,
  autoRenew: false,
  cancelAtPeriodEnd: true,
  pendingPlanId: null,
  pendingPlanEffectiveAt: null,
  pausedAt: null,
  lastFailureAt: null,
  recontractClaimedAt: null,
  createdAt: PERIOD_START,
  updatedAt: CLAIMED_UPDATED_AT,
};

function expiredRow(overrides: Row = {}): Row {
  return { ...EXPIRED_SELECT, ...overrides };
}

function activeRow(overrides: Row = {}): Row {
  return {
    ...EXPIRED_SELECT,
    status: SubscriptionStatus.active,
    autoRenew: true,
    autoChargeConsentAt: PERIOD_START,
    autoChargeRevokedAt: null,
    cancelAtPeriodEnd: false,
    periods: [],
    charges: [],
    consents: [],
    ...overrides,
  };
}

function chargeRow(overrides: Row = {}): Row {
  return {
    id: CHARGE_ID,
    reference: 'sub_daily',
    status: SubscriptionChargeStatus.pending,
    attempt: 1,
    checkoutSessionId: null,
    updatedAt: NOW,
    ...overrides,
  };
}

interface Harness {
  service: SubscriptionPaymentsService;
  prisma: {
    subscription: { findUnique: jest.Mock; updateMany: jest.Mock; updateManyAndReturn: jest.Mock };
    subscriptionPeriod: { findFirst: jest.Mock; findUnique: jest.Mock };
    subscriptionCharge: {
      findFirst: jest.Mock;
      findUnique: jest.Mock;
      updateMany: jest.Mock;
    };
    $transaction: jest.Mock;
  };
  tx: {
    $queryRaw: jest.Mock;
    subscription: { updateMany: jest.Mock; updateManyAndReturn: jest.Mock };
    subscriptionPeriod: {
      findFirst: jest.Mock;
      findUnique: jest.Mock;
      create: jest.Mock;
      updateMany: jest.Mock;
    };
    subscriptionCharge: { create: jest.Mock; updateMany: jest.Mock };
    subscriptionEvent: { create: jest.Mock };
  };
  gateway: { createCheckoutSession: jest.Mock };
}

function buildHarness(row: Row = expiredRow()): Harness {
  const tx: Harness['tx'] = {
    $queryRaw: jest.fn(lockQuery()),

    subscription: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      updateManyAndReturn: jest.fn().mockResolvedValue([{ updatedAt: TAKEN_OVER_AT }]),
    },
    subscriptionPeriod: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue({ status: 'pending', paidAt: null }),
      create: jest.fn().mockResolvedValue({ id: 'period-new' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    subscriptionCharge: {
      create: jest.fn().mockResolvedValue({ id: 'charge-new', reference: 'sub_ref' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
  };

  const prisma: Harness['prisma'] = {
    subscription: {
      findUnique: jest.fn().mockResolvedValue(row),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      updateManyAndReturn: jest.fn().mockResolvedValue([{ updatedAt: CLAIMED_UPDATED_AT }]),
    },
    subscriptionPeriod: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue({ status: 'pending', paidAt: null }),
    },
    subscriptionCharge: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: jest.fn(async (callback: (client: unknown) => unknown) => callback(tx)),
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

function start(harness: Harness) {
  return harness.service.start(
    ESTABLISHMENT_ID,
    ACTOR_ID,
    { planId: 'premium', periodicity: 'yearly' },
    NOW,
  );
}

describe('Recontratación vencida — la publicación verifica la reclamación por CAS', () => {
  it('compara marca y versión dentro de la transacción, antes de publicar el período', async () => {
    const harness = buildHarness();

    await start(harness);

    expect(harness.tx.subscription.updateMany).toHaveBeenCalledWith({
      where: {
        id: SUBSCRIPTION_ID,
        status: SubscriptionStatus.pending_payment,
        recontractClaimedAt: NOW,
        updatedAt: CLAIMED_UPDATED_AT,
      },
      data: { updatedAt: NOW },
    });
    const verifyOrder = harness.tx.subscription.updateMany.mock.invocationCallOrder[0];
    const periodOrder = harness.tx.subscriptionPeriod.create.mock.invocationCallOrder[0];
    const transactionOrder = harness.prisma.$transaction.mock.invocationCallOrder[0];
    expect(verifyOrder).toBeGreaterThan(transactionOrder);
    expect(verifyOrder).toBeLessThan(periodOrder);
  });

  it('si otra petición retomó la reclamación, no publica período, cargo ni evento', async () => {
    const harness = buildHarness();
    harness.tx.subscription.updateMany.mockResolvedValue({ count: 0 });

    await expect(start(harness)).rejects.toMatchObject({
      status: 409,
      code: 'SUBSCRIPTION_ALREADY_EXISTS',
    });

    expect(harness.tx.subscriptionPeriod.create).not.toHaveBeenCalled();
    expect(harness.tx.subscriptionCharge.create).not.toHaveBeenCalled();
    expect(harness.tx.subscriptionEvent.create).not.toHaveBeenCalled();
    expect(harness.tx.subscriptionPeriod.updateMany).not.toHaveBeenCalled();
  });

  it('toma la reclamación abandonada en una transacción con la fila bloqueada', async () => {
    const harness = buildHarness(
      expiredRow({
        status: SubscriptionStatus.pending_payment,
        recontractClaimedAt: STALE_CLAIM_AT,
        updatedAt: STALE_CLAIM_AT,
      }),
    );

    const view = await start(harness);

    // El bloqueo de la fila y la condición de versión van en la transacción de
    // la recuperación: sin ellos el dueño vencido podría publicar a la vez.
    expect(harness.tx.$queryRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = harness.tx.$queryRaw.mock.calls[0] as [string[], string];
    expect(strings.join('?')).toContain('FOR UPDATE');
    expect(values[0]).toBe(SUBSCRIPTION_ID);
    expect(harness.tx.subscription.updateManyAndReturn).toHaveBeenCalledWith({
      where: {
        id: SUBSCRIPTION_ID,
        status: SubscriptionStatus.pending_payment,
        recontractClaimedAt: STALE_CLAIM_AT,
        updatedAt: STALE_CLAIM_AT,
      },
      data: expect.objectContaining({ status: SubscriptionStatus.pending_payment }),
      select: { updatedAt: true },
    });
    // La publicación vuelve a verificar contra la versión que devolvió el CAS.
    expect(harness.tx.subscription.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          recontractClaimedAt: NOW,
          updatedAt: TAKEN_OVER_AT,
        }),
      }),
    );
    expect(view.subscriptionId).toBe(SUBSCRIPTION_ID);
  });

  it('no retoma la reclamación abandonada si su período ya existe', async () => {
    const harness = buildHarness(
      expiredRow({
        status: SubscriptionStatus.pending_payment,
        recontractClaimedAt: STALE_CLAIM_AT,
        updatedAt: STALE_CLAIM_AT,
      }),
    );
    harness.tx.subscriptionPeriod.findFirst.mockResolvedValue({ id: 'period-live' });

    await expect(start(harness)).rejects.toMatchObject({
      code: 'SUBSCRIPTION_ALREADY_EXISTS',
    });

    expect(harness.tx.subscription.updateManyAndReturn).not.toHaveBeenCalled();
    expect(harness.gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('dos recuperaciones simultáneas: solo una gana la versión', async () => {
    const harness = buildHarness(
      expiredRow({
        status: SubscriptionStatus.pending_payment,
        recontractClaimedAt: STALE_CLAIM_AT,
        updatedAt: STALE_CLAIM_AT,
      }),
    );
    harness.tx.subscription.updateManyAndReturn.mockResolvedValue([]);

    await expect(start(harness)).rejects.toMatchObject({
      code: 'SUBSCRIPTION_ALREADY_EXISTS',
    });

    expect(harness.tx.subscriptionPeriod.create).not.toHaveBeenCalled();
  });
});

describe('Sesión de pago — intento diario abandonado', () => {
  function payableHarness(charge: Row, subscription: Row = activeRow()): Harness {
    const harness = buildHarness(subscription);
    harness.prisma.subscriptionPeriod.findFirst.mockResolvedValue({
      id: PERIOD_ID,
      amountMinor: 49_900n,
      currency: 'COP',
      startsAt: PERIOD_START,
    });
    harness.prisma.subscriptionCharge.findFirst.mockResolvedValue(charge);
    return harness;
  }

  function session(harness: Harness) {
    return harness.service.createPaymentSession(ESTABLISHMENT_ID, ACTOR_ID, NOW);
  }

  it('409 mientras la reserva está dentro del margen, sin abrir checkout', async () => {
    const harness = payableHarness(
      chargeRow({ updatedAt: new Date(NOW.getTime() - 60_000) }),
    );

    await expect(session(harness)).rejects.toMatchObject({
      status: 409,
      code: 'SUBSCRIPTION_PAYMENT_IN_PROGRESS',
    });

    expect(harness.gateway.createCheckoutSession).not.toHaveBeenCalled();
    expect(harness.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('recupera el mismo intento tras un fallo técnico sin sesión', async () => {
    const harness = payableHarness(chargeRow({
      status: SubscriptionChargeStatus.failed,
      updatedAt: new Date(NOW.getTime() - DAILY_RESERVATION_LEASE_MS - 1),
    }));
    await session(harness);
    expect(harness.tx.subscriptionCharge.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({id: CHARGE_ID,status: 'failed',providerTransactionId:null}),
      data: expect.objectContaining({status:'pending'}),
    }));
  });

  it('adquiere el intento antes de la red y guarda la sesión sobre la versión adquirida', async () => {
    const abandonedAt = new Date(NOW.getTime() - DAILY_RESERVATION_LEASE_MS - 60_000);
    const harness = payableHarness(chargeRow({ updatedAt: abandonedAt }));

    const view = await session(harness);

    // La adquisición renueva el lease antes de llamar al gateway: es lo que
    // impide que otra petición llegue a DaviPay con el mismo intento.
    expect(harness.tx.subscriptionCharge.updateMany).toHaveBeenCalledWith({
      where: {
        id: CHARGE_ID,
        checkoutSessionId: null,
        status: SubscriptionChargeStatus.pending,
        providerTransactionId: null,
        updatedAt: abandonedAt,
      },
      data: { status: SubscriptionChargeStatus.pending, updatedAt: NOW },
    });
    expect(
      harness.tx.subscriptionCharge.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(harness.gateway.createCheckoutSession.mock.invocationCallOrder[0]);
    expect(harness.gateway.createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(harness.gateway.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({ reference: 'sub_daily' }),
    );
    // La red queda fuera de la transacción y el CAS compara la versión
    // adquirida, no la que se leyó antes de renovar el lease.
    expect(
      harness.gateway.createCheckoutSession.mock.invocationCallOrder[0],
    ).toBeLessThan(harness.prisma.$transaction.mock.invocationCallOrder[1]);
    expect(harness.tx.subscriptionCharge.updateMany).toHaveBeenCalledWith({
      where: {
        id: CHARGE_ID,
        checkoutSessionId: null,
        status: SubscriptionChargeStatus.pending,
        updatedAt: NOW,
        providerTransactionId: null,
      },
      data: {
        status: SubscriptionChargeStatus.pending,
        checkoutSessionId: 'sess-1',
        updatedAt: NOW,
      },
    });
    expect(harness.tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'payment_session_created',
        metadata: expect.objectContaining({
          reference: 'sub_daily',
          recovered: true,
        }),
      }),
    });
    expect(view).toMatchObject({
      chargeId: CHARGE_ID,
      reference: 'sub_daily',
      checkout: { sessionId: 'sess-1' },
    });
  });

  it('la recuperación manual no depende del consentimiento automático', async () => {
    const harness = payableHarness(
      chargeRow({ updatedAt: new Date(NOW.getTime() - DAILY_RESERVATION_LEASE_MS - 60_000) }),
      activeRow({
        autoChargeRevokedAt: new Date(PERIOD_END.getTime() + 60_000),
      }),
    );

    const view = await session(harness);

    expect(view.checkout.sessionId).toBe('sess-1');
    expect(harness.gateway.createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(harness.tx.subscriptionCharge.updateMany).toHaveBeenCalledTimes(2);
  });

  it('dos recuperaciones simultáneas: una espera en el gateway y la otra recibe 409 sin segunda llamada', async () => {
    const harness = payableHarness(
      chargeRow({ updatedAt: new Date(NOW.getTime() - DAILY_RESERVATION_LEASE_MS - 60_000) }),
    );
    // La primera petición adquiere el intento; la segunda ya no encuentra la
    // versión leída porque el lease se renovó.
    harness.tx.subscriptionCharge.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    // La segunda tampoco encuentra sesión guardada: la ganadora sigue dentro
    // de la llamada al gateway.
    harness.prisma.subscriptionCharge.findUnique.mockResolvedValue({
      id: CHARGE_ID,
      reference: 'sub_daily',
      status: SubscriptionChargeStatus.pending,
      checkoutSessionId: null,
    });

    let releaseGateway: (session: Row) => void = () => undefined;
    const insideGateway = new Promise<Row>((resolve) => {
      releaseGateway = resolve;
    });
    harness.gateway.createCheckoutSession.mockImplementation(() => insideGateway);

    const winner = session(harness);
    await Promise.resolve();
    // La perdedora no abre un segundo checkout: responde 409 en el acto.
    await expect(session(harness)).rejects.toMatchObject({
      status: 409,
      code: 'SUBSCRIPTION_PAYMENT_IN_PROGRESS',
    });
    expect(harness.gateway.createCheckoutSession).toHaveBeenCalledTimes(1);

    releaseGateway({
      sessionId: 'sess-1',
      checkoutScriptUrl: 'https://gateway.test/checkout.js',
      testMode: true,
    });
    const view = await winner;

    expect(view.checkout.sessionId).toBe('sess-1');
    expect(harness.gateway.createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(harness.tx.subscriptionCharge.updateMany).toHaveBeenCalledTimes(3);
    expect(harness.tx.subscriptionEvent.create).toHaveBeenCalledTimes(1);
  });

  it('si el gateway falla, el lease queda renovado y el siguiente intento responde 409', async () => {
    const harness = payableHarness(
      chargeRow({ updatedAt: new Date(NOW.getTime() - DAILY_RESERVATION_LEASE_MS - 60_000) }),
    );
    harness.gateway.createCheckoutSession.mockRejectedValue(new Error('gateway down'));

    await expect(session(harness)).rejects.toThrow('gateway down');

    // El intento sigue pendiente, sin sesión y con el lease nuevo: no se
    // escribe nada y la siguiente petición espera el margen.
    expect(harness.tx.subscriptionCharge.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: SubscriptionChargeStatus.pending, updatedAt: NOW } }),
    );
    expect(harness.tx.subscriptionCharge.updateMany).toHaveBeenCalledTimes(1);
    expect(harness.tx.subscriptionEvent.create).not.toHaveBeenCalled();

    harness.prisma.subscriptionCharge.findFirst.mockResolvedValue(
      chargeRow({ updatedAt: NOW }),
    );
    await expect(session(harness)).rejects.toMatchObject({
      code: 'SUBSCRIPTION_PAYMENT_IN_PROGRESS',
    });
    expect(harness.gateway.createCheckoutSession).toHaveBeenCalledTimes(1);
  });

  it('un webhook que concilia durante el checkout no se pisa: responde PERIOD_ALREADY_PAID', async () => {
    const harness = payableHarness(
      chargeRow({ updatedAt: new Date(NOW.getTime() - DAILY_RESERVATION_LEASE_MS - 60_000) }),
    );
    harness.gateway.createCheckoutSession.mockImplementation(async () => {
      // El webhook confirmó el cobro mientras la sesión estaba en vuelo.
      harness.tx.subscriptionCharge.updateMany.mockResolvedValue({ count: 0 });
      harness.prisma.subscriptionCharge.findUnique.mockResolvedValue({
        id: CHARGE_ID,
        reference: 'sub_daily',
        status: SubscriptionChargeStatus.paid,
        checkoutSessionId: null,
      });
      return {
        sessionId: 'sess-1',
        checkoutScriptUrl: 'https://gateway.test/checkout.js',
        testMode: true,
      };
    });

    await expect(session(harness)).rejects.toMatchObject({
      status: 409,
      code: 'PERIOD_ALREADY_PAID',
    });

    expect(harness.tx.subscriptionEvent.create).not.toHaveBeenCalled();
    expect(harness.tx.subscriptionCharge.updateMany).toHaveBeenCalledTimes(2);
  });

  it('la petición que no llega al gateway devuelve la sesión ya guardada si sigue pendiente', async () => {
    const harness = payableHarness(
      chargeRow({ updatedAt: new Date(NOW.getTime() - DAILY_RESERVATION_LEASE_MS - 60_000) }),
    );
    harness.tx.subscriptionCharge.updateMany.mockResolvedValue({ count: 0 });
    harness.prisma.subscriptionCharge.findUnique.mockResolvedValue({
      id: CHARGE_ID,
      reference: 'sub_daily',
      status: SubscriptionChargeStatus.pending,
      checkoutSessionId: 'sess-winner',
    });

    const view = await session(harness);

    expect(view.checkout.sessionId).toBe('sess-winner');
    expect(view.chargeId).toBe(CHARGE_ID);
    expect(harness.gateway.createCheckoutSession).not.toHaveBeenCalled();
    expect(harness.tx.subscriptionEvent.create).not.toHaveBeenCalled();
  });

  it('sin sesión guardada, la petición que no adquiere el intento responde 409 sin red', async () => {
    const harness = payableHarness(
      chargeRow({ updatedAt: new Date(NOW.getTime() - DAILY_RESERVATION_LEASE_MS - 60_000) }),
    );
    harness.tx.subscriptionCharge.updateMany.mockResolvedValue({ count: 0 });
    harness.prisma.subscriptionCharge.findUnique.mockResolvedValue({
      id: CHARGE_ID,
      reference: 'sub_daily',
      status: SubscriptionChargeStatus.pending,
      checkoutSessionId: null,
    });

    await expect(session(harness)).rejects.toMatchObject({
      status: 409,
      code: 'SUBSCRIPTION_PAYMENT_IN_PROGRESS',
    });
    expect(harness.gateway.createCheckoutSession).not.toHaveBeenCalled();
    expect(harness.tx.subscriptionEvent.create).not.toHaveBeenCalled();
  });

  it('revalida el período al publicar la sesión: cerrado durante el checkout responde PERIOD_ALREADY_PAID', async () => {
    const harness = payableHarness(
      chargeRow({ updatedAt: new Date(NOW.getTime() - DAILY_RESERVATION_LEASE_MS - 60_000) }),
    );
    harness.gateway.createCheckoutSession.mockImplementation(async () => {
      // Mientras la sesión estaba en vuelo el período se cerró (por ejemplo, al
      // aprobarse una transferencia): el cargo sigue existiendo, pero el
      // bloqueo ya no encuentra el período abierto.
      harness.tx.$queryRaw.mockImplementation(
        lockQuery({
          period: [
            periodLockRow({
              period_status: SubscriptionPeriodStatus.paid,
              period_paid_at: NOW,
            }),
          ],
        }),
      );
      harness.tx.subscriptionPeriod.findUnique.mockResolvedValue({
        status: 'paid',
        paidAt: NOW,
      });
      return {
        sessionId: 'sess-1',
        checkoutScriptUrl: 'https://gateway.test/checkout.js',
        testMode: true,
      };
    });

    await expect(session(harness)).rejects.toMatchObject({
      status: 409,
      code: 'PERIOD_ALREADY_PAID',
    });
    expect(harness.tx.subscriptionEvent.create).not.toHaveBeenCalled();
  });

  it('un reporte de transferencia pendiente impide publicar la sesión del intento manual', async () => {
    const harness = payableHarness(
      chargeRow({ updatedAt: new Date(NOW.getTime() - DAILY_RESERVATION_LEASE_MS - 60_000) }),
    );
    harness.gateway.createCheckoutSession.mockImplementation(async () => {
      // El período sigue abierto, pero un reporte de transferencia pendiente es
      // la otra forma de pagarlo: la sesión no se publica contra él.
      harness.tx.$queryRaw.mockImplementation(lockQuery({ pendingTransfer: true }));
      return {
        sessionId: 'sess-1',
        checkoutScriptUrl: 'https://gateway.test/checkout.js',
        testMode: true,
      };
    });

    await expect(session(harness)).rejects.toMatchObject({
      status: 409,
      code: 'SUBSCRIPTION_PAYMENT_IN_PROGRESS',
    });
    expect(harness.tx.subscriptionEvent.create).not.toHaveBeenCalled();
  });

  it('un período cerrado no devuelve una sesión guardada de un intento anterior', async () => {
    const harness = payableHarness(
      chargeRow({ updatedAt: new Date(NOW.getTime() - DAILY_RESERVATION_LEASE_MS - 60_000) }),
    );
    harness.tx.subscriptionCharge.updateMany.mockResolvedValue({ count: 0 });
    harness.prisma.subscriptionCharge.findUnique.mockResolvedValue({
      id: CHARGE_ID,
      reference: 'sub_daily',
      status: SubscriptionChargeStatus.pending,
      checkoutSessionId: 'sess-winner',
    });
    harness.prisma.subscriptionPeriod.findUnique.mockResolvedValue({
      status: 'paid',
      paidAt: NOW,
    });

    await expect(session(harness)).rejects.toMatchObject({
      status: 409,
      code: 'PERIOD_ALREADY_PAID',
    });
    expect(harness.gateway.createCheckoutSession).not.toHaveBeenCalled();
  });
});

/**
 * Recontratación vencida — fallo local después de abrir la sesión.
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

const OLD_CYCLE_START = new Date('2026-12-01T00:00:00.000Z');
const OLD_CYCLE_END = new Date('2027-01-01T00:00:00.000Z');
const OLD_PENDING_EFFECTIVE_AT = new Date('2027-01-05T00:00:00.000Z');
const RESTART_CLAIMED_UPDATED_AT = new Date('2027-01-20T00:00:01.000Z');

function expiredRestartRow(overrides: Row = {}): Row {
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
    updatedAt: RESTART_CLAIMED_UPDATED_AT,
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

interface RestartHarness {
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

function buildRestartHarness(row: Row = expiredRestartRow()): RestartHarness {
  const tx: RestartHarness['tx'] = {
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

  const prisma: RestartHarness['prisma'] = {
    subscription: {
      findUnique: jest.fn().mockResolvedValue(row),
      updateManyAndReturn: jest.fn().mockResolvedValue([{ updatedAt: RESTART_CLAIMED_UPDATED_AT }]),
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

function startRestart(
  harness: RestartHarness,
  planId = 'premium',
  periodicity: 'monthly' | 'yearly' = 'yearly',
) {
  return harness.service.start(
    ESTABLISHMENT_ID,
    ACTOR_ID,
    { planId, periodicity },
    NOW,
  );
}

describe('Recontratación vencida — fallo local después de abrir la sesión', () => {
  it('devuelve la reclamación y conserva el error de la transacción', async () => {
    const harness = buildRestartHarness();
    const original = new Error('period insert failed');
    harness.prisma.$transaction.mockRejectedValue(original);

    await expect(startRestart(harness)).rejects.toBe(original);

    expect(harness.gateway.createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(harness.tx.subscriptionPeriod.create).not.toHaveBeenCalled();
  });

  it('también la devuelve si falla el evento dentro de la transacción', async () => {
    const harness = buildRestartHarness();
    const original = new Error('outbox down');
    harness.tx.subscriptionEvent.create.mockRejectedValue(original);

    await expect(startRestart(harness)).rejects.toBe(original);

    // El período y el cargo se intentaron, pero la transacción no confirmó.
    expect(harness.tx.subscriptionPeriod.create).toHaveBeenCalledTimes(1);
    expect(harness.tx.subscriptionCharge.create).toHaveBeenCalledTimes(1);
    expect(harness.prisma.subscription.updateMany).toHaveBeenCalledTimes(1);
  });

  it('libera solo la fila pendiente y en la versión que reclamó', async () => {
    const harness = buildRestartHarness();
    harness.prisma.$transaction.mockRejectedValue(new Error('period insert failed'));

    await expect(startRestart(harness)).rejects.toThrow('period insert failed');

    expect(harness.prisma.subscription.updateMany).toHaveBeenCalledWith({
      where: {
        id: SUBSCRIPTION_ID,
        status: SubscriptionStatus.pending_payment,
        updatedAt: RESTART_CLAIMED_UPDATED_AT,
      },
      data: RESTORED_CONTRACT,
    });
  });

  it('restaura todas las fechas y banderas que borra la reclamación', async () => {
    const harness = buildRestartHarness();
    harness.gateway.createCheckoutSession.mockRejectedValue(new Error('gateway down'));

    await expect(startRestart(harness)).rejects.toThrow('gateway down');

    const release = harness.prisma.subscription.updateMany.mock.calls[0][0] as {
      data: Row;
    };
    expect(release.data).toEqual(RESTORED_CONTRACT);
    expect(release.data.currentPeriodStart).toEqual(OLD_CYCLE_START);
    expect(release.data.currentPeriodEnd).toEqual(OLD_CYCLE_END);
    expect(release.data.cancelAtPeriodEnd).toBe(true);
  });

  it('un cambio concurrente o un pago confirmado no se sobrescribe', async () => {
    const harness = buildRestartHarness();
    // El pago se confirmó (o la fila cambió) antes de la compensación: la
    // actualización condicional no encuentra su versión.
    harness.prisma.subscription.updateMany.mockResolvedValue({ count: 0 });
    const original = new Error('period insert failed');
    harness.prisma.$transaction.mockRejectedValue(original);

    await expect(startRestart(harness)).rejects.toBe(original);

    expect(harness.prisma.subscription.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: SubscriptionStatus.pending_payment,
          updatedAt: RESTART_CLAIMED_UPDATED_AT,
        }),
      }),
    );
  });

  it('tras la devolución, la sede puede reintentar el alta', async () => {
    const harness = buildRestartHarness();
    harness.prisma.$transaction.mockRejectedValue(new Error('period insert failed'));

    await expect(startRestart(harness)).rejects.toThrow('period insert failed');
    expect(harness.prisma.subscription.updateMany).toHaveBeenCalledTimes(1);

    // Segundo intento sobre la fila ya devuelta: la reclamación vuelve a
    // entrar y esta vez la transacción confirma.
    const restoredAt = new Date('2027-01-20T00:05:00.000Z');
    harness.prisma.subscription.findUnique.mockResolvedValue(
      expiredRestartRow({ updatedAt: restoredAt }),
    );
    harness.prisma.subscription.updateManyAndReturn.mockResolvedValue([
      { updatedAt: new Date('2027-01-20T00:05:01.000Z') },
    ]);
    harness.prisma.$transaction.mockImplementation(
      async (callback: (client: unknown) => unknown) => callback(harness.tx),
    );

    const view = await startRestart(harness);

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

