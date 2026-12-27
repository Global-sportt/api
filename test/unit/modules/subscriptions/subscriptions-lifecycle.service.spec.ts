import { AppError } from '@/common/errors/app-error';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService } from '@/config/app-config.service';
import type {
  PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  SubscriptionBillingService,
} from '@/modules/subscriptions/subscriptions-billing.service';
import {
  SubscriptionConfirmationsService,
} from '@/modules/subscriptions/subscriptions-confirmations.service';
import {
  SubscriptionConsentService,
} from '@/modules/subscriptions/subscriptions-consents.service';
import {
  SubscriptionLifecycleService,
} from '@/modules/subscriptions/subscriptions-lifecycle.service';
import {
  releaseUpgradeClaim,
  saveUpgradeSession,
} from '@/modules/subscriptions/subscriptions-upgrade-claim';
import { lockQuery, lockedSubscriptionRow } from './mocks/payment-reservation.mock';
import { ACTOR_ID, CHARGE_REFERENCE, CHARGE_ROW_ID, CURRENCY, ESTABLISHMENT_ID, FOREIGN_CURRENCY, GATEWAY_BASE_URL, GATEWAY_CHECKOUT_SCRIPT_URL, LOCAL_API_PUBLIC_URL, LOCAL_WEB_APP_URL, QUOTE_ID, SUBSCRIPTION_ID } from './mocks/subscription-fixtures';
import { RECONCILIATION_REFERENCE } from './mocks/subscription-reconciliation.mock';

/**
 * Pruebas focales del contrato de cotización y de la conciliación del webhook.
 *
 * El ciclo de referencia es el del informe: 1 de enero a 1 de febrero (31 días)
 * con Básico 49.900 y Premium 99.900. Cotizado el 20 de enero a las 00:00, el
 * prorrateo son 19.354 COP; confirmarlo diez minutos después no puede moverlo.
 */

const CYCLE_START = new Date('2027-01-01T00:00:00.000Z');
const CYCLE_END = new Date('2027-02-01T00:00:00.000Z');
const PRICED_AT = new Date('2027-01-20T00:00:00.000Z');
/** 49.900 → 99.900 por los 12 días que quedaban de 31. */
const QUOTED_MINOR = 19_354n;
/** Reclamo de un intento anterior, fuera de la ventana de `UPGRADE_CLAIM_TTL_MS`. */
const STALE_CLAIMED_AT = new Date(PRICED_AT.getTime() - 10 * 60 * 1000);

type Row = Record<string, unknown>;

function subscriptionRow(overrides: Row = {}): Row {
  return {
    id: SUBSCRIPTION_ID,
    establishmentId: ESTABLISHMENT_ID,
    planId: 'basic',
    status: 'active',
    periodicity: 'monthly',
    priceMinor: 49_900n,
    currency: CURRENCY,
    currentPeriodStart: CYCLE_START,
    currentPeriodEnd: CYCLE_END,
    nextChargeAt: CYCLE_END,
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
    createdAt: CYCLE_START,
    updatedAt: CYCLE_START,
    periods: [],
    charges: [],
    consents: [],
    ...overrides,
  };
}

function quoteRow(overrides: Row = {}): Row {
  return {
    id: QUOTE_ID,
    subscriptionId: SUBSCRIPTION_ID,
    fromPlanId: 'basic',
    toPlanId: 'premium',
    amountMinor: QUOTED_MINOR,
    currency: CURRENCY,
    periodStart: CYCLE_START,
    periodEnd: CYCLE_END,
    remainingDays: 12,
    status: 'pending',
    expiresAt: new Date(PRICED_AT.getTime() + 30 * 60 * 1000),
    confirmedAt: null,
    createdAt: PRICED_AT,
    ...overrides,
  };
}

function webhookRow(overrides: Row = {}): Row {
  return {
    charge_id: CHARGE_ROW_ID,
    subscription_id: SUBSCRIPTION_ID,
    period_id: null,
    quote_id: QUOTE_ID,
    charge_status: 'pending',
    provider_transaction_id: null,
    charge_provider_ref: null,
    reference: CHARGE_REFERENCE,
    amount_minor: QUOTED_MINOR,
    currency: CURRENCY,
    subscription_status: 'active',
    establishment_id: ESTABLISHMENT_ID,
    plan_id: 'basic',
    periodicity: 'monthly',
    pending_plan_id: 'premium',
    pending_plan_effective_at: PRICED_AT,
    current_period_start: CYCLE_START,
    current_period_end: CYCLE_END,
    paused_at: null,
    period_starts_at: null,
    period_ends_at: null,
    period_plan_id: null,
    period_status: null,
    to_plan_id: 'premium',
    quote_period_start: CYCLE_START,
    quote_period_end: CYCLE_END,
    ...overrides,
  };
}

function confirmation(overrides: Row = {}) {
  return {
    reference: CHARGE_REFERENCE,
    providerRef: RECONCILIATION_REFERENCE,
    providerTransactionId: 'tx-1',
    status: 'approved',
    rawStatus: 'Aceptada',
    amountMinor: QUOTED_MINOR,
    currency: CURRENCY,
    test: false,
    ...overrides,
  };
}

function buildHarness(
  row: Row = subscriptionRow(),
  options: { liveMode?: boolean } = {},
) {
  // Transacciones cuyo callback terminó (es decir, que hicieron commit).
  const commits = { count: 0 };
  const tx = {
    // Los bloqueos compartidos contestan la fila de su tabla: el contrato
    // bloqueado es el del ciclo de referencia, que es el que la pasada diaria
    // cobra al vencer (`currentPeriodEnd === periodStart`). El doble se tipa
    // como `jest.Mock` genérico porque las pruebas del webhook lo sustituyen
    // por la fila que su propia consulta devuelve.
    $queryRaw: jest.fn(
      lockQuery({
        subscription: [
          lockedSubscriptionRow({
            current_period_start: CYCLE_START,
            current_period_end: CYCLE_END,
          }),
        ],
      }),
    ) as jest.Mock,
    $executeRaw: jest.fn().mockResolvedValue(1),
    subscription: {
      findUnique: jest.fn().mockResolvedValue(row),
      update: jest.fn(async ({ data }: { data: Row }) => subscriptionRow(data)),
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
    subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
    establishment: { update: jest.fn().mockResolvedValue({ id: ESTABLISHMENT_ID }) },
  };

  const prisma = {
    subscription: {
      findUnique: jest.fn().mockResolvedValue(row),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(async ({ data }: { data: Row }) =>
        subscriptionRow(data as Row),
      ),
    },
    subscriptionPeriod: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'period-1' }),
      update: jest.fn(),
    },
    subscriptionCharge: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: CHARGE_ROW_ID, reference: CHARGE_REFERENCE }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    subscriptionQuote: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(async ({ data }: { data: Row }) => ({
        id: QUOTE_ID,
        status: 'pending',
        confirmedAt: null,
        ...data,
      })),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
    establishment: { update: jest.fn().mockResolvedValue({ id: ESTABLISHMENT_ID }) },
    $transaction: jest.fn(async (callback: (client: unknown) => unknown) => {
      const result = await callback(tx);
      // Solo cuenta cuando el callback termina: un throw dentro del callback
      // es un rollback en PostgreSQL, no un commit.
      commits.count += 1;
      return result;
    }),
  };

  // La reclamación del ascenso lee y escribe dentro de la transacción: los
  // dobles se comparten con el cliente Prisma para que cada test configure el
  // estado de la cotización y del cobro en un solo sitio.
  const billingRedemption = { findUnique: jest.fn().mockResolvedValue(null) };
  Object.assign(tx, { billingRedemption });
  Object.assign(prisma, { billingRedemption });
  tx.subscriptionPeriod.create = prisma.subscriptionPeriod.create;
  prisma.subscriptionCharge.create = tx.subscriptionCharge.create;
  tx.subscription.findUnique = prisma.subscription.findUnique;
  tx.subscriptionQuote.findFirst = prisma.subscriptionQuote.findFirst;
  tx.subscriptionQuote.create = prisma.subscriptionQuote.create;
  tx.subscriptionCharge.findFirst = prisma.subscriptionCharge.findFirst;
  tx.subscriptionCharge.findMany = prisma.subscriptionCharge.findMany;
  tx.subscriptionCharge.findUnique = prisma.subscriptionCharge.findUnique;

  const logger = { raw: { info: jest.fn(), warn: jest.fn() } };
  const gateway = {
    createCheckoutSession: jest.fn().mockResolvedValue({
      sessionId: 'sess-1',
      checkoutScriptUrl: GATEWAY_CHECKOUT_SCRIPT_URL,
      testMode: true,
    }),
    parseConfirmation: jest.fn(),
    verifyConfirmation: jest.fn(async () => undefined),
  };
  const config = {
    davipayConfig: {
      baseUrl: GATEWAY_BASE_URL,
      checkoutScriptUrl: GATEWAY_CHECKOUT_SCRIPT_URL,
      publicKey: 'pub',
      privateKey: 'priv',
      customerId: 'customer',
      pKey: 'pkey',
      testMode: options.liveMode !== true,
      rejectInternational: true,
      internationalSurchargeRate: 0.008,
    },
    apiPublicUrl: LOCAL_API_PUBLIC_URL,
    env: { WEB_APP_URL: LOCAL_WEB_APP_URL },
  };

  return {
    prisma,
    tx,
    commits,
    logger,
    gateway,
    config,
    lifecycle: new SubscriptionLifecycleService(
      prisma as unknown as PrismaService,
      config as unknown as AppConfigService,
      gateway as unknown as PaymentGateway,
    ),
    confirmations: new SubscriptionConfirmationsService(
      prisma as unknown as PrismaService,
      config as unknown as AppConfigService,
      logger as unknown as AppLogger,
      gateway as unknown as PaymentGateway,
    ),
    billing: new SubscriptionBillingService(
      prisma as unknown as PrismaService,
      config as unknown as AppConfigService,
      logger as unknown as AppLogger,
      gateway as unknown as PaymentGateway,
    ),
    consents: new SubscriptionConsentService(
      prisma as unknown as PrismaService,
      logger as unknown as AppLogger,
    ),
  };
}

describe('Cotización de ascenso — importe y vigencia', () => {
  it('conserva el importe cotizado aunque se confirme diez minutos después', async () => {
    const { lifecycle, prisma, gateway } = buildHarness();
    const quote = await lifecycle.quoteUpgrade(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      'premium',
      PRICED_AT,
    );

    expect(quote.amountMinor).toBe(QUOTED_MINOR.toString());
    // El instante de cotización queda escrito: el importe no depende del reloj
    // de la base ni del de la confirmación.
    expect(prisma.subscriptionQuote.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ createdAt: PRICED_AT }),
    });

    prisma.subscriptionQuote.findFirst.mockResolvedValue(quoteRow());
    const later = new Date(PRICED_AT.getTime() + 10 * 60 * 1000);

    const checkout = await lifecycle.confirmUpgrade(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      QUOTE_ID,
      true,
      later,
    );

    expect(checkout.amountMinor).toBe(QUOTED_MINOR.toString());
    expect(gateway.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({ amountMinor: QUOTED_MINOR }),
    );
  });

  it('la cotización del 17 de diciembre sigue valiendo a las 00:10 (1 dic – 1 ene)', async () => {
    const start = new Date('2026-12-01T00:00:00.000Z');
    const end = new Date('2027-01-01T00:00:00.000Z');
    const pricedAt = new Date('2026-12-17T00:00:00.000Z');
    const { lifecycle, prisma, gateway } = buildHarness(
      subscriptionRow({
        currentPeriodStart: start,
        currentPeriodEnd: end,
        nextChargeAt: end,
      }),
    );

    const quote = await lifecycle.quoteUpgrade(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      'premium',
      pricedAt,
    );
    expect(quote.amountMinor).toBe('24193');

    prisma.subscriptionQuote.findFirst.mockResolvedValue(
      quoteRow({
        periodStart: start,
        periodEnd: end,
        amountMinor: 24_193n,
        remainingDays: 15,
        createdAt: pricedAt,
        expiresAt: new Date(pricedAt.getTime() + 30 * 60 * 1000),
      }),
    );

    const checkout = await lifecycle.confirmUpgrade(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      QUOTE_ID,
      true,
      new Date('2026-12-17T00:10:00.000Z'),
    );

    expect(checkout.amountMinor).toBe('24193');
    expect(gateway.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({ amountMinor: 24_193n }),
    );
  });

  it('rechaza la cotización cuando el ciclo ya terminó', async () => {
    const { lifecycle, prisma, gateway } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(
      quoteRow({ expiresAt: new Date(CYCLE_END.getTime() + 30 * 60 * 1000) }),
    );

    await expect(
      lifecycle.confirmUpgrade(
        ESTABLISHMENT_ID,
        ACTOR_ID,
        QUOTE_ID,
        true,
        new Date('2027-02-01T00:05:00.000Z'),
      ),
    ).rejects.toMatchObject({ status: 409, code: 'CYCLE_ALREADY_ENDED' });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('rechaza la cotización si la suscripción ya renovó a otro ciclo', async () => {
    const { lifecycle, prisma, gateway } = buildHarness(
      subscriptionRow({
        currentPeriodStart: CYCLE_END,
        currentPeriodEnd: new Date('2027-03-01T00:00:00.000Z'),
        nextChargeAt: new Date('2027-03-01T00:00:00.000Z'),
      }),
    );
    prisma.subscriptionQuote.findFirst.mockResolvedValue(
      quoteRow({ expiresAt: new Date(PRICED_AT.getTime() + 60 * 60 * 1000) }),
    );

    await expect(
      lifecycle.confirmUpgrade(
        ESTABLISHMENT_ID,
        ACTOR_ID,
        QUOTE_ID,
        true,
        new Date(PRICED_AT.getTime() + 20 * 60 * 1000),
      ),
    ).rejects.toMatchObject({ status: 409, code: 'QUOTE_OUTDATED' });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('rechaza la cotización si el plan contratado ya cambió', async () => {
    const { lifecycle, prisma, gateway } = buildHarness(
      subscriptionRow({ planId: 'premium', priceMinor: 99_900n }),
    );
    prisma.subscriptionQuote.findFirst.mockResolvedValue(quoteRow());

    await expect(
      lifecycle.confirmUpgrade(
        ESTABLISHMENT_ID,
        ACTOR_ID,
        QUOTE_ID,
        true,
        new Date(PRICED_AT.getTime() + 60 * 1000),
      ),
    ).rejects.toMatchObject({ status: 409, code: 'QUOTE_OUTDATED' });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('la cotización caducada se marca expirada y no abre sesión', async () => {
    const { lifecycle, prisma, tx, gateway } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(
      quoteRow({ expiresAt: new Date(PRICED_AT.getTime() - 1) }),
    );

    await expect(
      lifecycle.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, PRICED_AT),
    ).rejects.toMatchObject({ status: 409, code: 'QUOTE_EXPIRED' });
    // La expiración es condicional a `pending`: una cotización confirmada es
    // estado final y no se sobrescribe.
    expect(tx.subscriptionQuote.updateMany).toHaveBeenCalledWith({
      where: { id: QUOTE_ID, status: 'pending' },
      data: { status: 'expired' },
    });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('la vista de checkout informa la moneda del cobro, no una fija', async () => {
    const { lifecycle, prisma } = buildHarness(
      subscriptionRow({ currency: FOREIGN_CURRENCY, priceMinor: 49_900n }),
    );
    prisma.subscriptionQuote.findFirst.mockResolvedValue(
      quoteRow({ currency: FOREIGN_CURRENCY }),
    );

    const checkout = await lifecycle.confirmUpgrade(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      QUOTE_ID,
      true,
      new Date(PRICED_AT.getTime() + 60 * 1000),
    );

    expect(checkout.currency).toBe(FOREIGN_CURRENCY);
  });
});

describe('Webhook — ascenso rechazado o tardío', () => {
  it('un ascenso rechazado no pausa ni baja la sede a Free', async () => {
    const { confirmations, tx, gateway } = buildHarness();
    gateway.parseConfirmation.mockReturnValue(
      confirmation({ status: 'declined', rawStatus: 'Rechazada', amountMinor: QUOTED_MINOR }),
    );
    tx.$queryRaw.mockResolvedValue([webhookRow()]);

    const result = await confirmations.handleConfirmation({}, PRICED_AT);

    expect(tx.subscriptionCharge.update).toHaveBeenCalledWith({
      where: { id: CHARGE_ROW_ID },
      data: expect.objectContaining({ status: 'declined' }),
    });
    // La cotización no puede reutilizarse. La suscripción no se toca: un
    // ascenso que nunca se pagó no puede cancelar la baja que la sede programó
    // para el fin de su propio ciclo.
    expect(tx.subscriptionQuote.update).toHaveBeenCalledWith({
      where: { id: QUOTE_ID },
      data: { status: 'expired' },
    });
    expect(tx.subscription.update).not.toHaveBeenCalled();
    expect(tx.establishment.update).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      chargeStatus: 'declined',
      subscriptionStatus: 'active',
      appliedPlanId: 'basic',
    });
  });

  it('un rechazo de período sí pausa y baja a Free', async () => {
    const { confirmations, tx, gateway } = buildHarness();
    gateway.parseConfirmation.mockReturnValue(
      confirmation({ status: 'declined', rawStatus: 'Rechazada', amountMinor: 49_900n }),
    );
    tx.$queryRaw.mockResolvedValue([
      webhookRow({
        quote_id: null,
        to_plan_id: null,
        period_id: 'period-1',
        period_starts_at: CYCLE_START,
        period_ends_at: CYCLE_END,
        pending_plan_id: null,
        pending_plan_effective_at: null,
        amount_minor: 49_900n,
      }),
    ]);

    const result = await confirmations.handleConfirmation({}, PRICED_AT);

    expect(tx.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'paused' }),
      }),
    );
    expect(tx.establishment.update).toHaveBeenCalledWith({
      where: { id: ESTABLISHMENT_ID },
      data: { planId: 'free' },
    });
    expect(result).toMatchObject({ chargeStatus: 'declined', subscriptionStatus: 'paused' });
  });

  it('un ascenso aprobado sin ciclo vigente va a conciliación', async () => {
    const { confirmations, tx, gateway } = buildHarness();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw.mockResolvedValue([
      webhookRow({ current_period_end: null }),
    ]);

    const result = await confirmations.handleConfirmation({}, PRICED_AT);

    // Sin el ciclo con el que comparar la cotización no hay forma de probar que
    // el importe prorrateado corresponde al contrato vigente: el dinero queda
    // registrado y no se activa ni se mueve el plan.
    expect(result).toMatchObject({
      chargeStatus: 'paid_unmatched',
      appliedPlanId: 'basic',
    });
    expect(tx.subscription.update).not.toHaveBeenCalled();
    expect(tx.establishment.update).not.toHaveBeenCalled();
    expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'payment_requires_reconciliation',
        metadata: expect.objectContaining({ reason: 'quote_cycle_moved' }),
      }),
    });
  });

  it('un ascenso aprobado conserva el ciclo ya cobrado', async () => {
    const { confirmations, tx, gateway } = buildHarness();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw.mockResolvedValue([webhookRow()]);

    await confirmations.handleConfirmation({}, PRICED_AT);

    const update = tx.subscription.update as jest.Mock;
    const data = update.mock.calls[0][0].data as Record<string, unknown>;
    expect(data).not.toHaveProperty('currentPeriodStart');
    expect(data).not.toHaveProperty('currentPeriodEnd');
    expect(data.nextChargeAt).toBe(CYCLE_END);
  });
});

describe('Webhook — respaldo verificable', () => {
  it('el modo real rechaza una transacción de pruebas', async () => {
    const { confirmations, prisma, tx, gateway } = buildHarness(
      subscriptionRow(),
      { liveMode: true },
    );
    gateway.parseConfirmation.mockReturnValue(
      confirmation({ test: true }),
    );

    await expect(
      confirmations.handleConfirmation({}, PRICED_AT),
    ).rejects.toMatchObject({ status: 400, code: 'GATEWAY_TEST_TRANSACTION' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.subscriptionCharge.update).not.toHaveBeenCalled();
  });

  it('el modo de pruebas sí acepta la transacción de pruebas', async () => {
    const { confirmations, tx, gateway } = buildHarness();
    gateway.parseConfirmation.mockReturnValue(confirmation({ test: true }));
    tx.$queryRaw.mockResolvedValue([webhookRow()]);

    const result = await confirmations.handleConfirmation({}, PRICED_AT);

    expect(result).toMatchObject({ chargeStatus: 'paid', appliedPlanId: 'premium' });
  });

  it('rechaza una transacción firmada ya aplicada a otro cobro', async () => {
    const { confirmations, tx, gateway } = buildHarness();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw.mockResolvedValue([webhookRow()]);
    // La firma cubre la transacción, no la factura: el mismo pago aprobado no
    // puede acreditar otro cobro.
    tx.subscriptionCharge.findFirst.mockResolvedValue({ id: 'charge-otro' });

    await expect(
      confirmations.handleConfirmation({}, PRICED_AT),
    ).rejects.toMatchObject({
      status: 409,
      code: 'SUBSCRIPTION_TRANSACTION_REPLAYED',
    });
    expect(tx.subscriptionCharge.update).not.toHaveBeenCalled();
    expect(tx.subscription.update).not.toHaveBeenCalled();
    expect(tx.establishment.update).not.toHaveBeenCalled();
  });
});

describe('Webhook — autenticación del resultado con la pasarela', () => {
  it('un resultado no autenticado deja el cobro, el plan y la sede intactos', async () => {
    const { confirmations, prisma, tx, gateway } = buildHarness();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    gateway.verifyConfirmation.mockRejectedValueOnce(
      new AppError(
        502,
        'GATEWAY_VERIFICATION_UNAVAILABLE',
        'No se pudo autenticar el resultado con la pasarela.',
        { retryable: true },
      ),
    );

    await expect(
      confirmations.handleConfirmation({}, PRICED_AT),
    ).rejects.toMatchObject({
      status: 502,
      code: 'GATEWAY_VERIFICATION_UNAVAILABLE',
    });

    // Reintentable: no se abrió la transacción ni se escribió nada, así el
    // período sigue pendiente y el proveedor puede volver a entregar el webhook.
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.subscriptionCharge.update).not.toHaveBeenCalled();
    expect(tx.subscription.update).not.toHaveBeenCalled();
    expect(tx.subscriptionPeriod.update).not.toHaveBeenCalled();
    expect(tx.establishment.update).not.toHaveBeenCalled();
  });

  it('una confirmación que la pasarela contradice se rechaza sin mutaciones', async () => {
    const { confirmations, prisma, tx, gateway } = buildHarness();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    gateway.verifyConfirmation.mockRejectedValueOnce(
      new AppError(
        409,
        'GATEWAY_VERIFICATION_MISMATCH',
        'La pasarela no confirma la transacción recibida.',
        { field: 'x_response' },
      ),
    );

    await expect(
      confirmations.handleConfirmation({}, PRICED_AT),
    ).rejects.toMatchObject({
      status: 409,
      code: 'GATEWAY_VERIFICATION_MISMATCH',
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.establishment.update).not.toHaveBeenCalled();
  });

  it('verifica antes de abrir la transacción y aplica la confirmación auténtica', async () => {
    const { confirmations, prisma, tx, gateway } = buildHarness();
    const parsed = confirmation();
    gateway.parseConfirmation.mockReturnValue(parsed);
    tx.$queryRaw.mockResolvedValue([webhookRow()]);

    const result = await confirmations.handleConfirmation({}, PRICED_AT);

    expect(gateway.verifyConfirmation).toHaveBeenCalledWith(parsed);
    expect(
      gateway.verifyConfirmation.mock.invocationCallOrder[0],
    ).toBeLessThan(prisma.$transaction.mock.invocationCallOrder[0]);
    expect(result).toMatchObject({
      chargeStatus: 'paid',
      appliedPlanId: 'premium',
    });
    expect(tx.establishment.update).toHaveBeenCalledWith({
      where: { id: ESTABLISHMENT_ID },
      data: { planId: 'premium' },
    });
  });
});

describe('Conciliación importe/moneda', () => {
  it('mismo importe con otra moneda queda sin conciliar', async () => {
    const { confirmations, tx, gateway } = buildHarness();
    gateway.parseConfirmation.mockReturnValue(
      confirmation({ currency: FOREIGN_CURRENCY }),
    );
    tx.$queryRaw.mockResolvedValue([webhookRow()]);

    const result = await confirmations.handleConfirmation({}, PRICED_AT);

    expect(result).toMatchObject({ chargeStatus: 'paid_unmatched' });
    expect(tx.subscription.update).not.toHaveBeenCalled();
    expect(tx.establishment.update).not.toHaveBeenCalled();
  });

  it.each([{amountMinor:null},{currency:null},{amountMinor:null,currency:null}])(
    'si tras verificar faltan datos de pago, exige conciliación (%p)', async missing => {
      const { confirmations, tx, gateway } = buildHarness();
      gateway.parseConfirmation.mockReturnValue(confirmation(missing));
      tx.$queryRaw.mockResolvedValue([webhookRow()]);
      const result = await confirmations.handleConfirmation({}, PRICED_AT);
      expect(result).toMatchObject({ chargeStatus:'paid_unmatched' });
      expect(tx.subscription.update).not.toHaveBeenCalled();
      expect(tx.establishment.update).not.toHaveBeenCalled();
    },
  );
});

describe('Consentimiento de cobro automático — uno solo', () => {
  it('repetir la concesión no reescribe ni duplica el consentimiento', async () => {
    const { consents, prisma } = buildHarness(
      subscriptionRow({ autoChargeConsentAt: CYCLE_START }),
    );

    const view = await consents.grantAutoChargeConsent(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      PRICED_AT,
    );

    expect(view.autoChargeConsent.granted).toBe(true);
    expect(view.autoChargeConsent.grantedAt).toBe(CYCLE_START.toISOString());
    expect(prisma.subscription.update).not.toHaveBeenCalled();
    expect(prisma.subscriptionEvent.create).not.toHaveBeenCalled();
  });

  it('tras revocar, conceder de nuevo es un consentimiento nuevo', async () => {
    const { consents, tx } = buildHarness(
      subscriptionRow({
        autoChargeConsentAt: CYCLE_START,
        autoChargeRevokedAt: new Date('2027-01-15T00:00:00.000Z'),
      }),
    );
    tx.subscription.updateMany.mockResolvedValue({ count: 1 });
    tx.subscription.findUniqueOrThrow.mockResolvedValue(
      subscriptionRow({ autoChargeConsentAt: PRICED_AT }),
    );

    await consents.grantAutoChargeConsent(ESTABLISHMENT_ID, ACTOR_ID, PRICED_AT);

    // La concesión es una escritura condicional: solo escribe y audita la
    // petición que encuentra el consentimiento revocado, y ambas cosas van en
    // la misma transacción.
    expect(tx.subscription.updateMany).toHaveBeenCalledWith({
      where: {
        id: SUBSCRIPTION_ID,
        OR: [
          { autoChargeConsentAt: null },
          { autoChargeRevokedAt: { not: null } },
        ],
      },
      data: { autoChargeConsentAt: PRICED_AT, autoChargeRevokedAt: null },
    });
    expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'auto_charge_consent_granted' }),
    });
  });
});

describe('Vencimiento — atómico e idempotente', () => {
  it('dos ejecuciones simultáneas no duplican el evento ni la vuelta a Free', async () => {
    const { billing, prisma, tx } = buildHarness(
      subscriptionRow({ cancelAtPeriodEnd: true, pendingPlanId: 'free' }),
    );
    prisma.subscription.findMany.mockResolvedValue([
      {
        id: SUBSCRIPTION_ID,
        establishmentId: ESTABLISHMENT_ID,
        planId: 'basic',
        periodicity: 'monthly',
        priceMinor: 49_900n,
        currency: CURRENCY,
        currentPeriodEnd: CYCLE_END,
        pendingPlanId: 'free',
        pendingPlanEffectiveAt: CYCLE_END,
        cancelAtPeriodEnd: true,
        autoRenew: true,
        autoChargeConsentAt: null,
        autoChargeRevokedAt: null,
      },
    ]);
    tx.subscription.updateMany.mockResolvedValue({ count: 0 });

    const summary = await billing.runDailyBilling(CYCLE_END);

    expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
    expect(tx.establishment.update).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ expired: 0, skipped: 1 });
  });

  it('el vencimiento escribe estado, evento y plan en la misma transacción', async () => {
    const { billing, prisma, tx } = buildHarness(
      subscriptionRow({ cancelAtPeriodEnd: true, pendingPlanId: 'free' }),
    );
    prisma.subscription.findMany.mockResolvedValue([
      {
        id: SUBSCRIPTION_ID,
        establishmentId: ESTABLISHMENT_ID,
        planId: 'basic',
        periodicity: 'monthly',
        priceMinor: 49_900n,
        currency: CURRENCY,
        currentPeriodEnd: CYCLE_END,
        pendingPlanId: 'free',
        pendingPlanEffectiveAt: CYCLE_END,
        cancelAtPeriodEnd: true,
        autoRenew: true,
        autoChargeConsentAt: null,
        autoChargeRevokedAt: null,
      },
    ]);
    tx.subscription.updateMany.mockResolvedValue({ count: 1 });

    const summary = await billing.runDailyBilling(CYCLE_END);

    expect(tx.subscription.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: SUBSCRIPTION_ID,
          status: 'active',
          cancelAtPeriodEnd: true,
        }),
      }),
    );
    expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'subscription_expired' }),
    });
    expect(tx.establishment.update).toHaveBeenCalledWith({
      where: { id: ESTABLISHMENT_ID },
      data: { planId: 'free' },
    });
    expect(summary).toMatchObject({ expired: 1 });
  });
});

describe('Cobro automático — consentimiento revocado', () => {
  const dueRow = () => ({
    id: SUBSCRIPTION_ID,
    establishmentId: ESTABLISHMENT_ID,
    planId: 'basic',
    periodicity: 'monthly',
    priceMinor: 49_900n,
    currency: CURRENCY,
    currentPeriodEnd: CYCLE_END,
    pendingPlanId: null,
    pendingPlanEffectiveAt: null,
    cancelAtPeriodEnd: false,
    autoRenew: true,
    autoChargeConsentAt: CYCLE_START,
    autoChargeRevokedAt: new Date('2027-01-10T00:00:00.000Z'),
  });

  it('revocado después de concederlo: el cron no abre sesión ni cobra', async () => {
    const { billing, prisma, gateway } = buildHarness();
    prisma.subscription.findMany.mockResolvedValue([dueRow()]);

    const summary = await billing.runDailyBilling(CYCLE_END);

    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
    expect(prisma.subscriptionCharge.create).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ withoutSession: 1, charged: 0 });
  });

  it('concedido de nuevo después de revocar: vuelve a cobrar', async () => {
    const { billing, prisma, gateway } = buildHarness();
    prisma.subscription.findMany.mockResolvedValue([
      {
        ...dueRow(),
        autoChargeRevokedAt: new Date('2027-01-10T00:00:00.000Z'),
        autoChargeConsentAt: new Date('2027-01-12T00:00:00.000Z'),
      },
    ]);

    const summary = await billing.runDailyBilling(CYCLE_END);

    expect(gateway.createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(summary).toMatchObject({ charged: 1 });
  });
});

describe('Cola diaria — más de un lote', () => {
  it('recorre los 100 pendientes y llega al siguiente lote', async () => {
    const { billing, prisma } = buildHarness();
    const blocked = Array.from({ length: 100 }, (_, index) => ({
      id: `sub-${String(index).padStart(3, '0')}`,
      establishmentId: ESTABLISHMENT_ID,
      planId: 'basic',
      periodicity: 'monthly',
      priceMinor: 49_900n,
      currency: CURRENCY,
      currentPeriodEnd: CYCLE_END,
      nextChargeAt: CYCLE_END,
      pendingPlanId: null,
      pendingPlanEffectiveAt: null,
      cancelAtPeriodEnd: false,
      autoRenew: true,
      autoChargeConsentAt: null,
      autoChargeRevokedAt: null,
    }));
    prisma.subscription.findMany
      .mockResolvedValueOnce(blocked)
      .mockResolvedValueOnce([{ ...blocked[0], id: 'sub-last' }]);

    const summary = await billing.runDailyBilling(CYCLE_END);

    expect(summary).toMatchObject({ evaluated: 101, withoutSession: 101 });
    expect(prisma.subscription.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          status: 'active',
          nextChargeAt: { lte: CYCLE_END },
          OR: [
            { nextChargeAt: { gt: CYCLE_END } },
            { nextChargeAt: CYCLE_END, id: { gt: 'sub-099' } },
          ],
        },
        take: 100,
      }),
    );
    expect(prisma.subscription.findMany.mock.calls[1][0]).not.toHaveProperty(
      'cursor',
    );
  });
});

describe('Plan del período — lo persistido, nunca el plan vigente', () => {
  it('una renovación Básica pendiente de una sede Premium no la asciende', async () => {
    const { confirmations, tx, gateway } = buildHarness(
      subscriptionRow({ planId: 'premium', priceMinor: 99_900n }),
    );
    gateway.parseConfirmation.mockReturnValue(confirmation({ amountMinor: 49_900n }));
    tx.$queryRaw.mockResolvedValue([
      webhookRow({
        quote_id: null,
        to_plan_id: null,
        period_id: 'period-basic',
        period_starts_at: CYCLE_START,
        period_ends_at: CYCLE_END,
        period_plan_id: null,
        period_status: 'pending',
        amount_minor: 49_900n,
        plan_id: 'premium',
      }),
    ]);

    const result = await confirmations.handleConfirmation({}, PRICED_AT);

    // El importe persistido identifica el plan comprado: el período se pagó
    // como Básico y así se aplica, aunque hoy la sede tenga Premium.
    expect(tx.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ planId: 'basic', priceMinor: 49_900n }),
      }),
    );
    expect(tx.establishment.update).toHaveBeenCalledWith({
      where: { id: ESTABLISHMENT_ID },
      data: { planId: 'basic' },
    });
    expect(result).toMatchObject({ appliedPlanId: 'basic' });
  });

  it('sin evidencia no activa ni toca el plan: deja el período para conciliar', async () => {
    const { confirmations, tx, gateway } = buildHarness(
      subscriptionRow({ planId: 'premium', priceMinor: 99_900n }),
    );
    gateway.parseConfirmation.mockReturnValue(confirmation({ amountMinor: 12_345n }));
    tx.$queryRaw.mockResolvedValue([
      webhookRow({
        quote_id: null,
        to_plan_id: null,
        period_id: 'period-legacy',
        period_starts_at: CYCLE_START,
        period_ends_at: CYCLE_END,
        period_plan_id: null,
        period_status: 'pending',
        amount_minor: 12_345n,
        plan_id: 'premium',
      }),
    ]);

    const result = await confirmations.handleConfirmation({}, PRICED_AT);

    // Un período histórico cuyo plan no se puede resolver no activa la
    // suscripción ni cambia la sede: el período se cierra (el dinero llegó y no
    // se vuelve a cobrar) y soporte decide el plan o la devolución.
    expect(tx.subscriptionPeriod.update).toHaveBeenCalledWith({
      where: { id: 'period-legacy' },
      data: { status: 'paid', paidAt: PRICED_AT },
    });
    expect(tx.subscription.update).not.toHaveBeenCalled();
    expect(tx.establishment.update).not.toHaveBeenCalled();
    expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'period_plan_unresolved' }),
    });
    expect(result).toMatchObject({
      chargeStatus: 'paid_unmatched',
      appliedPlanId: 'premium',
    });
  });
});

describe('Cobro automático — importe y moneda persistidos', () => {
  it('cobra lo que el período guarda, no un precio recalculado', async () => {
    const { billing, prisma, gateway } = buildHarness();
    prisma.subscription.findMany.mockResolvedValue([
      {
        id: SUBSCRIPTION_ID,
        establishmentId: ESTABLISHMENT_ID,
        planId: 'premium',
        periodicity: 'monthly',
        priceMinor: 99_900n,
        currency: CURRENCY,
        currentPeriodEnd: CYCLE_END,
        pendingPlanId: null,
        pendingPlanEffectiveAt: null,
        cancelAtPeriodEnd: false,
        autoRenew: true,
        autoChargeConsentAt: CYCLE_START,
        autoChargeRevokedAt: null,
      },
    ]);
    prisma.subscriptionPeriod.findUnique.mockResolvedValue({
      id: 'period-1',
      amountMinor: 12_345n,
      currency: FOREIGN_CURRENCY,
      planId: 'basic',
    });

    await billing.runDailyBilling(CYCLE_END);

    expect(gateway.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({ amountMinor: 12_345n, currency: FOREIGN_CURRENCY }),
    );
    expect(prisma.subscriptionCharge.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          periodId: 'period-1',
          amountMinor: 12_345n,
          currency: FOREIGN_CURRENCY,
        }),
      }),
    );
  });
});

describe('Webhook — cotización y período de un contrato superado', () => {
  it('el pago de una cotización de un ciclo anterior va a conciliación', async () => {
    const { confirmations, tx, gateway } = buildHarness();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw.mockResolvedValue([
      webhookRow({
        // La sede ya renovó: el ciclo vigente empieza donde terminaba la
        // cotización, aunque su TTL siga vivo.
        current_period_start: CYCLE_END,
        current_period_end: new Date('2027-03-01T00:00:00.000Z'),
      }),
    ]);

    const result = await confirmations.handleConfirmation({}, PRICED_AT);

    expect(result).toMatchObject({ chargeStatus: 'paid_unmatched' });
    expect(tx.subscription.update).not.toHaveBeenCalled();
    expect(tx.establishment.update).not.toHaveBeenCalled();
    expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'payment_requires_reconciliation',
        metadata: expect.objectContaining({ reason: 'quote_cycle_moved' }),
      }),
    });
  });

  it('un cobro aprobado de un período skipped no desplaza el contrato nuevo', async () => {
    const { confirmations, tx, gateway } = buildHarness();
    gateway.parseConfirmation.mockReturnValue(confirmation({ amountMinor: 49_900n }));
    tx.$queryRaw.mockResolvedValue([
      webhookRow({
        quote_id: null,
        to_plan_id: null,
        period_id: 'period-old',
        period_starts_at: CYCLE_START,
        period_ends_at: CYCLE_END,
        period_plan_id: 'basic',
        period_status: 'skipped',
        amount_minor: 49_900n,
      }),
    ]);

    const result = await confirmations.handleConfirmation({}, PRICED_AT);

    expect(result).toMatchObject({ chargeStatus: 'paid_unmatched' });
    expect(tx.subscriptionPeriod.update).not.toHaveBeenCalled();
    expect(tx.subscription.update).not.toHaveBeenCalled();
    expect(tx.establishment.update).not.toHaveBeenCalled();
  });

  it('un rechazo tardío de un período skipped no pausa el plan nuevo', async () => {
    const { confirmations, tx, gateway } = buildHarness();
    gateway.parseConfirmation.mockReturnValue(
      confirmation({ status: 'declined', rawStatus: 'Rechazada', amountMinor: 49_900n }),
    );
    tx.$queryRaw.mockResolvedValue([
      webhookRow({
        quote_id: null,
        to_plan_id: null,
        period_id: 'period-old',
        period_starts_at: CYCLE_START,
        period_ends_at: CYCLE_END,
        period_plan_id: 'basic',
        period_status: 'skipped',
        amount_minor: 49_900n,
      }),
    ]);

    const result = await confirmations.handleConfirmation({}, PRICED_AT);

    expect(result).toMatchObject({
      chargeStatus: 'declined',
      subscriptionStatus: 'active',
      appliedPlanId: 'basic',
    });
    expect(tx.subscription.update).not.toHaveBeenCalled();
    expect(tx.subscriptionPeriod.update).not.toHaveBeenCalled();
    expect(tx.establishment.update).not.toHaveBeenCalled();
  });
});

describe('Ascenso — un solo intento vivo', () => {
  it('cotizar de nuevo expira la cotización anterior', async () => {
    const { lifecycle, tx } = buildHarness();

    await lifecycle.quoteUpgrade(ESTABLISHMENT_ID, ACTOR_ID, 'premium', PRICED_AT);

    // Cotización, expiración y evento comparten transacción.
    expect(tx.subscriptionQuote.updateMany).toHaveBeenCalledWith({
      where: {
        subscriptionId: SUBSCRIPTION_ID,
        status: 'pending',
        NOT: { id: QUOTE_ID },
      },
      data: { status: 'expired' },
    });
    expect(tx.subscriptionQuote.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ createdAt: PRICED_AT }),
      }),
    );
    expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'upgrade_quoted' }),
    });
  });

  it('no abre una segunda sesión si otro ascenso tiene el pago abierto', async () => {
    const { lifecycle, prisma, gateway } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(quoteRow());
    prisma.subscriptionCharge.findMany.mockResolvedValue([
      {
        id: 'charge-otro',
        checkoutSessionId: 'sess-otro',
        updatedAt: PRICED_AT,
        quote: { status: 'confirmed', expiresAt: CYCLE_END },
      },
    ]);

    await expect(
      lifecycle.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, PRICED_AT),
    ).rejects.toMatchObject({ code: 'UPGRADE_ALREADY_IN_PROGRESS' });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('reintentar una cotización rechazada no devuelve el checkout muerto', async () => {
    const { lifecycle, prisma, gateway } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(
      quoteRow({ status: 'confirmed', confirmedAt: PRICED_AT }),
    );
    prisma.subscriptionCharge.findUnique.mockResolvedValue({
      id: CHARGE_ROW_ID,
      reference: CHARGE_REFERENCE,
      checkoutSessionId: 'sess-old',
      status: 'declined',
    });

    await expect(
      lifecycle.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, PRICED_AT),
    ).rejects.toMatchObject({ code: 'QUOTE_NOT_PAYABLE' });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('un intento vivo de otro ciclo no bloquea el ascenso actual', async () => {
    const { lifecycle, prisma } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(quoteRow());
    prisma.subscriptionCharge.findMany.mockResolvedValue([]);

    await lifecycle.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, PRICED_AT);

    // El bloqueo se limita al mismo ciclo: una sesión impaga que quedó de un
    // ciclo anterior no congela el ascenso que se cotiza ahora.
    expect(prisma.subscriptionCharge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          quote: { periodStart: CYCLE_START, periodEnd: CYCLE_END },
        }),
      }),
    );
  });
});

describe('Ascenso — reclamación serializada antes de la pasarela', () => {
  it('toma el lock del ciclo y reclama el cobro antes de abrir el checkout', async () => {
    const { lifecycle, prisma, tx, gateway } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(quoteRow());

    await lifecycle.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, PRICED_AT);

    const lockOrder = (tx.$executeRaw as jest.Mock).mock.invocationCallOrder[0];
    const claimOrder = (tx.subscriptionCharge.create as jest.Mock).mock
      .invocationCallOrder[0];
    const checkoutOrder = (gateway.createCheckoutSession as jest.Mock).mock
      .invocationCallOrder[0];

    expect(lockOrder).toBeLessThan(claimOrder);
    expect(claimOrder).toBeLessThan(checkoutOrder);

    // La clave del lock incluye la suscripción y el inicio del ciclo.
    expect((tx.$executeRaw as jest.Mock).mock.calls[0][1]).toContain(
      `${SUBSCRIPTION_ID}:${CYCLE_START.toISOString()}`,
    );

    // El cobro se crea sin sesión: la sesión del proveedor se guarda después,
    // fuera de la transacción, con una actualización condicional.
    const claimed = (tx.subscriptionCharge.create as jest.Mock).mock.calls[0][0]
      .data;
    expect(claimed).toMatchObject({
      subscriptionId: SUBSCRIPTION_ID,
      quoteId: QUOTE_ID,
      amountMinor: QUOTED_MINOR,
      currency: CURRENCY,
    });
    expect(claimed.checkoutSessionId).toBeUndefined();
    expect(prisma.subscriptionCharge.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'charge-q',
        checkoutSessionId: null,
        status: 'pending',
        updatedAt: PRICED_AT,
      },
      data: { checkoutSessionId: 'sess-1' },
    });
  });

  it('con el reclamo en vuelo, el doble clic no abre una segunda sesión', async () => {
    const { lifecycle, prisma, tx, gateway } = buildHarness();
    // La primera petición ya reclamó: la cotización está confirmada y su cobro
    // sigue sin sesión, dentro de la ventana del reclamo.
    prisma.subscriptionQuote.findFirst.mockResolvedValue(
      quoteRow({ status: 'confirmed', confirmedAt: PRICED_AT }),
    );
    prisma.subscriptionCharge.findUnique.mockResolvedValue({
      id: 'charge-q',
      reference: CHARGE_REFERENCE,
      checkoutSessionId: null,
      status: 'pending',
      updatedAt: new Date(PRICED_AT.getTime() - 5_000),
    });

    await expect(
      lifecycle.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, PRICED_AT),
    ).rejects.toMatchObject({ status: 409, code: 'UPGRADE_CHECKOUT_PENDING' });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
    expect(tx.subscriptionCharge.create).not.toHaveBeenCalled();
  });

  it('un reclamo abandonado se reutiliza con la misma referencia', async () => {
    const { lifecycle, prisma, tx, gateway } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(
      quoteRow({ status: 'confirmed', confirmedAt: PRICED_AT }),
    );
    prisma.subscriptionCharge.findUnique.mockResolvedValue({
      id: 'charge-q',
      reference: CHARGE_REFERENCE,
      checkoutSessionId: null,
      status: 'pending',
      // Vencida la ventana del reclamo, la petición que lo tomó ya no está.
      updatedAt: new Date(PRICED_AT.getTime() - 5 * 60 * 1000),
    });

    await lifecycle.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, PRICED_AT);

    // La factura que el proveedor ya conoce no cambia.
    expect(gateway.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({ reference: CHARGE_REFERENCE }),
    );
    expect(tx.subscriptionCharge.create).not.toHaveBeenCalled();
    expect(tx.subscriptionCharge.update).toHaveBeenCalledWith({
      where: { id: 'charge-q' },
      data: { updatedAt: PRICED_AT },
    });
  });

  it('la repetición de una cotización con sesión viva devuelve la misma', async () => {
    const { lifecycle, prisma, gateway } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(
      quoteRow({ status: 'confirmed', confirmedAt: PRICED_AT }),
    );
    prisma.subscriptionCharge.findUnique.mockResolvedValue({
      id: 'charge-q',
      reference: CHARGE_REFERENCE,
      checkoutSessionId: 'sess-live',
      status: 'pending',
      updatedAt: PRICED_AT,
    });

    const checkout = await lifecycle.confirmUpgrade(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      QUOTE_ID,
      true,
      PRICED_AT,
    );

    expect(checkout.checkout.sessionId).toBe('sess-live');
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('el fallo de la pasarela libera el reclamo y permite reintentar', async () => {
    const { lifecycle, prisma, tx, gateway } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(quoteRow());
    (gateway.createCheckoutSession as jest.Mock).mockRejectedValueOnce(
      new Error('pasarela caída'),
    );

    await expect(
      lifecycle.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, PRICED_AT),
    ).rejects.toThrow('pasarela caída');

    // El reclamo sin sesión se borra y la cotización vuelve a `pending`: el
    // fallo del proveedor no gasta la cotización ni bloquea el ciclo.
    expect(tx.subscriptionCharge.deleteMany).toHaveBeenCalledWith({
      where: {
        id: 'charge-q',
        checkoutSessionId: null,
        status: 'pending',
        updatedAt: PRICED_AT,
      },
    });
    expect(tx.subscriptionQuote.updateMany).toHaveBeenCalledWith({
      where: { id: QUOTE_ID, status: 'confirmed' },
      data: { status: 'pending', confirmedAt: null },
    });

    const retry = await lifecycle.confirmUpgrade(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      QUOTE_ID,
      true,
      PRICED_AT,
    );
    expect(gateway.createCheckoutSession).toHaveBeenCalledTimes(2);
    expect(retry.checkout.sessionId).toBe('sess-1');
  });

  it('el descenso escribe el cambio y su evento en la misma transacción', async () => {
    const { lifecycle, prisma, tx } = buildHarness();

    await lifecycle.scheduleDowngrade(ESTABLISHMENT_ID, ACTOR_ID, 'free', PRICED_AT);

    expect(tx.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: {
        id: SUBSCRIPTION_ID, status:'active', currentPeriodEnd:CYCLE_END, planId:'basic',
      } }),
    );
    expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'downgrade_scheduled' }),
    });
    expect(prisma.subscription.update).not.toHaveBeenCalled();
    expect(prisma.subscriptionEvent.create).not.toHaveBeenCalled();
  });
});

describe('Ascenso — la salida de dominio persiste antes del 409', () => {
  it('una cotización caducada queda `expired` aunque la petición termine en 409', async () => {
    const { lifecycle, prisma, tx, commits } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(
      quoteRow({ expiresAt: new Date(PRICED_AT.getTime() - 1_000) }),
    );

    await expect(
      lifecycle.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, PRICED_AT),
    ).rejects.toMatchObject({ status: 409, code: 'QUOTE_EXPIRED' });

    // La expiración se escribe dentro de la transacción y la transacción
    // termina: el 409 no la deshace.
    expect(tx.subscriptionQuote.updateMany).toHaveBeenCalledWith({
      where: { id: QUOTE_ID, status: 'pending' },
      data: { status: 'expired' },
    });
    expect(commits.count).toBe(1);
    expect(tx.subscriptionCharge.create).not.toHaveBeenCalled();
  });

  it('un intento que ya no puede cobrarse queda `failed` aunque la petición termine en 409', async () => {
    const { lifecycle, prisma, tx, commits, gateway } = buildHarness(
      subscriptionRow({ status: 'paused' }),
    );
    prisma.subscriptionQuote.findFirst.mockResolvedValue(
      quoteRow({ status: 'confirmed', confirmedAt: PRICED_AT }),
    );
    prisma.subscriptionCharge.findUnique.mockResolvedValue({
      id: 'charge-q',
      reference: CHARGE_REFERENCE,
      checkoutSessionId: null,
      status: 'pending',
      // Fuera de la ventana del reclamo: la petición que lo tomó ya no está.
      updatedAt: new Date(PRICED_AT.getTime() - 5 * 60 * 1000),
    });

    await expect(
      lifecycle.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, PRICED_AT),
    ).rejects.toMatchObject({ status: 409, code: 'SUBSCRIPTION_NOT_ACTIVE' });

    // El cierre del intento viaja en el commit: abandonado en `pending`, el
    // ciclo quedaba bloqueado para siempre.
    expect(tx.subscriptionCharge.updateMany).toHaveBeenCalledWith({
      where: { id: 'charge-q', checkoutSessionId: null, status: 'pending' },
      data: { status: 'failed' },
    });
    expect(commits.count).toBe(1);
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('un error inesperado sigue lanzándose dentro: la transacción no commitea', async () => {
    const { lifecycle, prisma, tx, commits, gateway } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(quoteRow());
    tx.subscriptionCharge.create.mockRejectedValueOnce(new Error('conexión perdida'));

    await expect(
      lifecycle.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, PRICED_AT),
    ).rejects.toThrow('conexión perdida');

    expect(commits.count).toBe(0);
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('un intento vencido sin sesión y con su cotización caducada no bloquea el ciclo', async () => {
    const { lifecycle, prisma, tx, gateway } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(quoteRow());
    prisma.subscriptionCharge.findMany.mockResolvedValue([
      {
        id: 'charge-viejo',
        checkoutSessionId: null,
        updatedAt: STALE_CLAIMED_AT,
        quote: {
          status: 'confirmed',
          expiresAt: new Date(PRICED_AT.getTime() - 60 * 1000),
        },
      },
    ]);

    await lifecycle.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, PRICED_AT);

    // El intento que nunca abrirá checkout se cierra y el ascenso nuevo sigue.
    expect(tx.subscriptionCharge.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['charge-viejo'] },
        checkoutSessionId: null,
        status: 'pending',
        OR: [{ id: 'charge-viejo', updatedAt: STALE_CLAIMED_AT }],
      },
      data: { status: 'failed' },
    });
    expect(gateway.createCheckoutSession).toHaveBeenCalledTimes(1);
  });

  it('un intento con sesión abierta bloquea aunque su ventana haya vencido', async () => {
    const { lifecycle, prisma, tx, gateway } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(quoteRow());
    prisma.subscriptionCharge.findMany.mockResolvedValue([
      {
        id: 'charge-vivo',
        checkoutSessionId: 'sess-otro',
        updatedAt: new Date(PRICED_AT.getTime() - 10 * 60 * 1000),
        quote: {
          status: 'confirmed',
          expiresAt: new Date(PRICED_AT.getTime() - 60 * 1000),
        },
      },
    ]);

    await expect(
      lifecycle.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, PRICED_AT),
    ).rejects.toMatchObject({ code: 'UPGRADE_ALREADY_IN_PROGRESS' });

    expect(tx.subscriptionCharge.updateMany).not.toHaveBeenCalled();
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });
});

describe('Ascenso — respuestas tardías tras retomar el mismo intento', () => {
  it('la liberación de un reclamo vencido no borra el intento de otra petición', async () => {
    const { prisma, tx } = buildHarness();
    // La fila ya no tiene el `updatedAt` que esta petición escribió: otra la
    // retomó después de que su ventana venciera.
    tx.subscriptionCharge.deleteMany.mockResolvedValue({ count: 0 });

    await releaseUpgradeClaim(prisma as unknown as PrismaService, {
      id: 'charge-q',
      reference: CHARGE_REFERENCE,
      claimedAt: PRICED_AT,
      quoteId: QUOTE_ID,
      subscriptionId: SUBSCRIPTION_ID,
      periodStart: CYCLE_START,
    });

    expect(tx.subscriptionCharge.deleteMany).toHaveBeenCalledWith({
      where: {
        id: 'charge-q',
        checkoutSessionId: null,
        status: 'pending',
        updatedAt: PRICED_AT,
      },
    });
    expect(tx.subscriptionQuote.updateMany).not.toHaveBeenCalled();
  });

  it('la sesión de una respuesta tardía no pisa la del reclamo vigente', async () => {
    const { prisma } = buildHarness();
    prisma.subscriptionCharge.updateMany.mockResolvedValue({ count: 0 });
    prisma.subscriptionCharge.findUnique.mockResolvedValue({
      checkoutSessionId: 'sess-nueva',
    });

    const sessionId = await saveUpgradeSession(
      prisma as unknown as PrismaService,
      { id: 'charge-q', claimedAt: PRICED_AT },
      'sess-tardia',
    );

    expect(prisma.subscriptionCharge.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'charge-q',
        checkoutSessionId: null,
        status: 'pending',
        updatedAt: PRICED_AT,
      },
      data: { checkoutSessionId: 'sess-tardia' },
    });
    expect(sessionId).toBe('sess-nueva');
  });

  it('sin sesión persistida, la respuesta tardía no inventa un checkout pagable', async () => {
    const { prisma } = buildHarness();
    prisma.subscriptionCharge.updateMany.mockResolvedValue({ count: 0 });
    prisma.subscriptionCharge.findUnique.mockResolvedValue({
      checkoutSessionId: null,
    });

    await expect(
      saveUpgradeSession(
        prisma as unknown as PrismaService,
        { id: 'charge-q', claimedAt: PRICED_AT },
        'sess-tardia',
      ),
    ).rejects.toMatchObject({ status: 409, code: 'QUOTE_NOT_PAYABLE' });
  });
});

describe('Ascenso — replay de una sesión ya abierta', () => {
  it('repite la sesión abierta aunque el TTL de la cotización haya vencido', async () => {
    const { lifecycle, prisma, gateway, tx } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(
      quoteRow({
        status: 'confirmed',
        confirmedAt: PRICED_AT,
        // El TTL venció después de abrir el checkout: la sesión sigue siendo la
        // del mismo contrato.
        expiresAt: new Date(PRICED_AT.getTime() - 60 * 1000),
      }),
    );
    prisma.subscriptionCharge.findUnique.mockResolvedValue({
      id: 'charge-q',
      reference: CHARGE_REFERENCE,
      checkoutSessionId: 'sess-live',
      status: 'pending',
      updatedAt: STALE_CLAIMED_AT,
    });

    const checkout = await lifecycle.confirmUpgrade(
      ESTABLISHMENT_ID,
      ACTOR_ID,
      QUOTE_ID,
      true,
      PRICED_AT,
    );

    expect(checkout.checkout.sessionId).toBe('sess-live');
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
    expect(tx.subscriptionCharge.create).not.toHaveBeenCalled();
    expect(tx.subscriptionCharge.updateMany).not.toHaveBeenCalled();
  });

  it('no repite la sesión si el ciclo ya terminó', async () => {
    const { lifecycle, prisma, gateway } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(
      quoteRow({
        status: 'confirmed',
        confirmedAt: PRICED_AT,
        expiresAt: new Date(CYCLE_END.getTime() + 60 * 60 * 1000),
      }),
    );
    prisma.subscriptionCharge.findUnique.mockResolvedValue({
      id: 'charge-q',
      reference: CHARGE_REFERENCE,
      checkoutSessionId: 'sess-live',
      status: 'pending',
      updatedAt: PRICED_AT,
    });

    await expect(
      lifecycle.confirmUpgrade(
        ESTABLISHMENT_ID,
        ACTOR_ID,
        QUOTE_ID,
        true,
        new Date('2027-02-01T00:05:00.000Z'),
      ),
    ).rejects.toMatchObject({ status: 409, code: 'CYCLE_ALREADY_ENDED' });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('no repite la sesión si el plan contratado cambió', async () => {
    const { lifecycle, prisma, gateway } = buildHarness(
      subscriptionRow({ planId: 'premium', priceMinor: 99_900n }),
    );
    prisma.subscriptionQuote.findFirst.mockResolvedValue(
      quoteRow({
        status: 'confirmed',
        confirmedAt: PRICED_AT,
        expiresAt: new Date(PRICED_AT.getTime() - 60 * 1000),
      }),
    );
    prisma.subscriptionCharge.findUnique.mockResolvedValue({
      id: 'charge-q',
      reference: CHARGE_REFERENCE,
      checkoutSessionId: 'sess-live',
      status: 'pending',
      updatedAt: STALE_CLAIMED_AT,
    });

    await expect(
      lifecycle.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, PRICED_AT),
    ).rejects.toMatchObject({ status: 409, code: 'QUOTE_OUTDATED' });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('una sesión nueva sigue exigiendo el TTL de la cotización', async () => {
    const { lifecycle, prisma, tx, gateway, commits } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(
      quoteRow({
        status: 'confirmed',
        confirmedAt: PRICED_AT,
        expiresAt: new Date(PRICED_AT.getTime() - 60 * 1000),
      }),
    );
    prisma.subscriptionCharge.findUnique.mockResolvedValue({
      id: 'charge-q',
      reference: CHARGE_REFERENCE,
      checkoutSessionId: null,
      status: 'pending',
      // Reclamo abandonado: habría que abrir un checkout nuevo.
      updatedAt: STALE_CLAIMED_AT,
    });

    await expect(
      lifecycle.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, PRICED_AT),
    ).rejects.toMatchObject({ status: 409, code: 'QUOTE_EXPIRED' });

    // El intento se cierra y el 409 persiste tras el commit: nada de reabrir el
    // checkout de una cotización que ya no se puede cobrar.
    expect(tx.subscriptionCharge.updateMany).toHaveBeenCalledWith({
      where: { id: 'charge-q', checkoutSessionId: null, status: 'pending' },
      data: { status: 'failed' },
    });
    expect(commits.count).toBe(1);
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });
});

describe('Ascenso — cierre condicional de intentos vencidos', () => {
  it('rechaza si una respuesta tardía guardó su sesión entre la lectura y el cierre', async () => {
    const { lifecycle, prisma, tx, gateway, commits } = buildHarness();
    prisma.subscriptionQuote.findFirst.mockResolvedValue(quoteRow());
    prisma.subscriptionCharge.findMany.mockResolvedValue([
      {
        id: 'charge-viejo',
        checkoutSessionId: null,
        updatedAt: STALE_CLAIMED_AT,
        quote: {
          status: 'expired',
          expiresAt: new Date(PRICED_AT.getTime() - 60 * 1000),
        },
      },
    ]);
    // La petición anterior guardó su sesión después de la lectura: su versión ya
    // no coincide con la leída, así que el cierre no encuentra ninguna fila.
    tx.subscriptionCharge.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      lifecycle.confirmUpgrade(ESTABLISHMENT_ID, ACTOR_ID, QUOTE_ID, true, PRICED_AT),
    ).rejects.toMatchObject({ status: 409, code: 'UPGRADE_ALREADY_IN_PROGRESS' });

    // El cierre lleva la versión leída por fila: sin coincidencia no se cierra
    // nada y la transacción no commitea.
    expect(tx.subscriptionCharge.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['charge-viejo'] },
        checkoutSessionId: null,
        status: 'pending',
        OR: [{ id: 'charge-viejo', updatedAt: STALE_CLAIMED_AT }],
      },
      data: { status: 'failed' },
    });
    expect(commits.count).toBe(0);
    expect(tx.subscriptionCharge.create).not.toHaveBeenCalled();
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });
});
