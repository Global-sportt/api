import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService } from '@/config/app-config.service';
import type {
  PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  SubscriptionConfirmationsService,
} from '@/modules/subscriptions/subscriptions-confirmations.service';
import { CHARGE_REFERENCE, CHARGE_ROW_ID, CURRENCY, ESTABLISHMENT_ID, GATEWAY_BASE_URL, GATEWAY_CHECKOUT_SCRIPT_URL, LOCAL_API_PUBLIC_URL, LOCAL_WEB_APP_URL, QUOTE_ID, SUBSCRIPTION_ID } from './mocks/subscription-fixtures';
import { RECONCILIATION_REFERENCE } from './mocks/subscription-reconciliation.mock';


/**
 * Regresiones de la revisión #80 sobre el ascenso pagado y el rechazo tardío.
 *
 * Las dos decisiones se toman contra la fila bloqueada y no contra la lectura
 * del cobro, que es anterior al bloqueo:
 *
 *  - Un ascenso pagado exige un contrato `active` en *su* ciclo y un ciclo que
 *    no haya terminado; si no, el dinero queda sin conciliar (`paid_unmatched`)
 *    en vez de revivir una suscripción vencida.
 *  - Un rechazo relee el período bajo el bloqueo: un período sustituido,
 *    `skipped`, `paid` o de un contrato reclamado no pausa nada y no borra la
 *    reclamación de la recontratación en vuelo.
 *  - El cambio agendado (`pending_plan_id` / `pending_plan_effective_at`) que
 *    se compara es el de la fila bloqueada, así que un descenso programado
 *    mientras el webhook esperaba no se borra.
 *
 * El orden de bloqueo (contrato y después su período) es el mismo que usa la
 * recontratación, y se verifica aquí por el SQL que se ejecuta.
 */

const CYCLE_START = new Date('2027-01-01T00:00:00.000Z');
const CYCLE_END = new Date('2027-02-01T00:00:00.000Z');
const NEXT_CYCLE_END = new Date('2027-03-01T00:00:00.000Z');
const PRICED_AT = new Date('2027-01-20T00:00:00.000Z');
const QUOTED_MINOR = 19_354n;

type Row = Record<string, unknown>;

/** Lectura del cobro, anterior al bloqueo (estado que puede estar viejo). */
function chargeRow(overrides: Row = {}): Row {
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
    pending_plan_id: null,
    pending_plan_effective_at: null,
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

/** Fila bloqueada del contrato (`SELECT ... FROM subscriptions FOR UPDATE`). */
function lockedSubscription(overrides: Row = {}): Row {
  return {
    subscription_status: 'active',
    current_period_start: CYCLE_START,
    current_period_end: CYCLE_END,
    pending_plan_id: null,
    pending_plan_effective_at: null,
    recontract_claimed_at: null,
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

interface Harness {
  confirmations: SubscriptionConfirmationsService;
  tx: {
    $queryRaw: jest.Mock;
    subscription: { update: jest.Mock };
    subscriptionPeriod: { update: jest.Mock };
    subscriptionCharge: { update: jest.Mock; findFirst: jest.Mock };
    subscriptionQuote: { update: jest.Mock };
    subscriptionEvent: { create: jest.Mock };
    establishment: { update: jest.Mock };
  };
  gateway: { parseConfirmation: jest.Mock; verifyConfirmation: jest.Mock };
}

function buildHarness(options: {
  charge?: Row;
  /** `null` simula que la fila del contrato ya no está. */
  subscription?: Row | null;
  /** `null` simula que el período ya no está. */
  period?: Row | null;
} = {}): Harness {
  const subscription = options.subscription ?? lockedSubscription();
  const period = options.period ?? { period_status: 'pending' };
  const charge = options.charge ?? chargeRow();

  const tx: Harness['tx'] = {
    // Cada lectura bloqueada devuelve su propia fila: la del cobro, la del
    // contrato y la del período. Un mock único devolvería la misma fila a las
    // tres y no probaría nada sobre el refresco.
    $queryRaw: jest.fn(async (sql: TemplateStringsArray) => {
      const text = String(sql[0]);
      if (text.includes('"subscription_charges"')) return [charge];
      if (text.includes('FROM "subscriptions" s')) {
        return subscription === null ? [] : [subscription];
      }
      if (text.includes('"subscription_periods" p')) {
        return period === null ? [] : [period];
      }
      return [];
    }),
    subscription: { update: jest.fn() },
    subscriptionPeriod: { update: jest.fn() },
    subscriptionCharge: { update: jest.fn(), findFirst: jest.fn().mockResolvedValue(null) },
    subscriptionQuote: { update: jest.fn() },
    subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
    establishment: { update: jest.fn() },
  };

  const prisma = {
    $transaction: jest.fn(async (callback: (client: unknown) => unknown) =>
      callback(tx),
    ),
    subscriptionCharge: { findFirst: jest.fn().mockResolvedValue(null) },
  };

  const logger = { raw: { info: jest.fn(), warn: jest.fn() } };
  const gateway = {
    parseConfirmation: jest.fn(),
    verifyConfirmation: jest.fn(async () => undefined),
    createCheckoutSession: jest.fn(),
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

  return {
    tx,
    gateway,
    confirmations: new SubscriptionConfirmationsService(
      prisma as unknown as PrismaService,
      config as unknown as AppConfigService,
      logger as unknown as AppLogger,
      gateway as unknown as PaymentGateway,
    ),
  };
}

/** SQL de cada lectura bloqueada, en el orden en que se ejecutó. */
function lockSql(tx: Harness['tx']): string[] {
  return (tx.$queryRaw as jest.Mock).mock.calls.map((call) =>
    // El template llega en trozos: los valores interpolados se sustituyen por
    // un marcador para poder leer la sentencia completa (incluido su FOR UPDATE).
    (call[0] as TemplateStringsArray)
      .join(' ? ')
      .replace(/\s+/g, ' ')
      .trim(),
  );
}

function subscriptionUpdateData(tx: Harness['tx']): Row {
  const calls = (tx.subscription.update as jest.Mock).mock.calls;
  return (calls[0]?.[0] as { data: Row }).data;
}

describe('Ascenso pagado — se decide sobre el contrato bloqueado', () => {
  it('una suscripción vencida no revive aunque la cotización coincida', async () => {
    const harness = buildHarness({
      // La lectura del cobro todavía la ve activa: el vencimiento llegó entre
      // esa lectura y el bloqueo.
      subscription: lockedSubscription({ subscription_status: 'expired' }),
    });
    harness.gateway.parseConfirmation.mockReturnValue(confirmation());

    const result = await harness.confirmations.handleConfirmation({}, PRICED_AT);

    expect(result).toMatchObject({
      chargeStatus: 'paid_unmatched',
      appliedPlanId: 'basic',
    });
    expect(harness.tx.subscription.update).not.toHaveBeenCalled();
    expect(harness.tx.subscriptionQuote.update).not.toHaveBeenCalled();
    expect(harness.tx.establishment.update).not.toHaveBeenCalled();
    expect(harness.tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'payment_requires_reconciliation',
        metadata: expect.objectContaining({ reason: 'subscription_not_active' }),
      }),
    });
  });

  it('un ciclo que ya terminó se descarta aunque las fechas coincidan', async () => {
    // Fila activa con el ciclo de la cotización, pero ya vencido: sin el
    // chequeo del reloj se aplicaría un ciclo terminado.
    const harness = buildHarness();
    harness.gateway.parseConfirmation.mockReturnValue(confirmation());

    const result = await harness.confirmations.handleConfirmation({}, CYCLE_END);

    expect(result).toMatchObject({ chargeStatus: 'paid_unmatched' });
    expect(harness.tx.subscription.update).not.toHaveBeenCalled();
    expect(harness.tx.establishment.update).not.toHaveBeenCalled();
    expect(harness.tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        metadata: expect.objectContaining({ reason: 'cycle_already_ended' }),
      }),
    });
  });

  it('un ciclo que la sede renovó mientras esperaba va a conciliación', async () => {
    const harness = buildHarness({
      subscription: lockedSubscription({
        current_period_start: CYCLE_END,
        current_period_end: NEXT_CYCLE_END,
      }),
    });
    harness.gateway.parseConfirmation.mockReturnValue(confirmation());

    const result = await harness.confirmations.handleConfirmation({}, PRICED_AT);

    expect(result).toMatchObject({ chargeStatus: 'paid_unmatched' });
    expect(harness.tx.subscription.update).not.toHaveBeenCalled();
    expect(harness.tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        metadata: expect.objectContaining({ reason: 'quote_cycle_moved' }),
      }),
    });
  });

  it('un descenso agendado mientras esperaba no se borra', async () => {
    const harness = buildHarness({
      // La lectura del cobro es anterior al descenso.
      charge: chargeRow(),
      subscription: lockedSubscription({
        pending_plan_id: 'free',
        pending_plan_effective_at: CYCLE_END,
      }),
    });
    harness.gateway.parseConfirmation.mockReturnValue(confirmation());

    const result = await harness.confirmations.handleConfirmation({}, PRICED_AT);

    expect(result).toMatchObject({ chargeStatus: 'paid', appliedPlanId: 'premium' });
    const data = subscriptionUpdateData(harness.tx);
    expect(data.planId).toBe('premium');
    // El descenso sigue agendado para el fin del ciclo.
    expect(data).not.toHaveProperty('pendingPlanId');
    expect(data).not.toHaveProperty('pendingPlanEffectiveAt');
    expect(data).not.toHaveProperty('cancelAtPeriodEnd');
  });

  it('un cambio heredado vencido al empezar el ciclo sí se consume', async () => {
    const harness = buildHarness({
      subscription: lockedSubscription({
        pending_plan_id: 'premium',
        pending_plan_effective_at: CYCLE_START,
      }),
    });
    harness.gateway.parseConfirmation.mockReturnValue(confirmation());

    await harness.confirmations.handleConfirmation({}, PRICED_AT);

    const data = subscriptionUpdateData(harness.tx);
    expect(data).toMatchObject({
      pendingPlanId: null,
      pendingPlanEffectiveAt: null,
      cancelAtPeriodEnd: false,
    });
  });
});

describe('Rechazo — relee el período bajo el bloqueo', () => {
  const periodCharge = (overrides: Row = {}) =>
    chargeRow({
      quote_id: null,
      to_plan_id: null,
      period_id: 'period-1',
      period_starts_at: CYCLE_START,
      period_ends_at: CYCLE_END,
      amount_minor: 49_900n,
      ...overrides,
    });
  const declined = () =>
    confirmation({ status: 'declined', rawStatus: 'Rechazada', amountMinor: 49_900n });

  it('bloquea el contrato antes que el período', async () => {
    const harness = buildHarness({ charge: periodCharge() });
    harness.gateway.parseConfirmation.mockReturnValue(declined());

    await harness.confirmations.handleConfirmation({}, PRICED_AT);

    // El contrato primero y el período después: el orden inverso abriría un
    // abrazo mortal contra la recontratación.
    const sql = lockSql(harness.tx);
    // La lectura del cobro también nombra los períodos en su LEFT JOIN, así que
    // solo cuentan los bloqueos propios.
    const locks = sql.filter((text) => !text.includes('"subscription_charges"'));
    const contractAt = locks.findIndex((text) => text.includes('FROM "subscriptions" s'));
    const periodAt = locks.findIndex((text) => text.includes('FROM "subscription_periods" p'));
    expect(contractAt).toBeGreaterThan(-1);
    expect(periodAt).toBeGreaterThan(contractAt);
    expect(locks[contractAt]).toContain('FOR UPDATE');
    expect(locks[periodAt]).toContain('FOR UPDATE');
  });

  it('un período que la recontratación cerró mientras esperaba no pausa nada', async () => {
    const harness = buildHarness({
      // La lectura del cobro todavía lo ve `pending`.
      charge: periodCharge(),
      subscription: lockedSubscription({ subscription_status: 'pending_payment' }),
      period: { period_status: 'skipped' },
    });
    harness.gateway.parseConfirmation.mockReturnValue(declined());

    const result = await harness.confirmations.handleConfirmation({}, PRICED_AT);

    expect(result).toMatchObject({ chargeStatus: 'declined', appliedPlanId: 'basic' });
    expect(harness.tx.subscription.update).not.toHaveBeenCalled();
    expect(harness.tx.subscriptionPeriod.update).not.toHaveBeenCalled();
    expect(harness.tx.establishment.update).not.toHaveBeenCalled();
    expect(harness.tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'payment_rejected_superseded' }),
    });
  });

  it('un período que otro intento ya pagó no vuelve a `failed` ni pausa', async () => {
    const harness = buildHarness({
      charge: periodCharge(),
      period: { period_status: 'paid' },
    });
    harness.gateway.parseConfirmation.mockReturnValue(declined());

    await harness.confirmations.handleConfirmation({}, PRICED_AT);

    expect(harness.tx.subscriptionPeriod.update).not.toHaveBeenCalled();
    expect(harness.tx.subscription.update).not.toHaveBeenCalled();
    expect(harness.tx.establishment.update).not.toHaveBeenCalled();
  });

  it('el período de un contrato reclamado no pausa el plan nuevo', async () => {
    const harness = buildHarness({
      charge: periodCharge(),
      subscription: lockedSubscription({
        subscription_status: 'pending_payment',
        recontract_claimed_at: new Date('2027-01-10T00:00:00.000Z'),
      }),
      period: { period_status: 'pending' },
    });
    harness.gateway.parseConfirmation.mockReturnValue(declined());

    await harness.confirmations.handleConfirmation({}, PRICED_AT);

    expect(harness.tx.subscription.update).not.toHaveBeenCalled();
    expect(harness.tx.subscriptionPeriod.update).not.toHaveBeenCalled();
    expect(harness.tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'payment_rejected_superseded' }),
    });
  });

  it('la pausa no borra la reclamación de un alta posterior al período', async () => {
    const harness = buildHarness({
      charge: periodCharge(),
      // Reclamación posterior al inicio del período rechazado: pertenece a un
      // alta en vuelo, no a este intento.
      subscription: lockedSubscription({
        recontract_claimed_at: new Date('2027-01-15T00:00:00.000Z'),
      }),
    });
    harness.gateway.parseConfirmation.mockReturnValue(declined());

    const result = await harness.confirmations.handleConfirmation({}, PRICED_AT);

    expect(result).toMatchObject({ chargeStatus: 'declined', subscriptionStatus: 'paused' });
    const data = subscriptionUpdateData(harness.tx);
    expect(data.status).toBe('paused');
    expect(data).not.toHaveProperty('recontractClaimedAt');
  });

  it('la pausa sí cierra la reclamación del propio intento', async () => {
    const harness = buildHarness({
      charge: periodCharge(),
      subscription: lockedSubscription({
        recontract_claimed_at: new Date('2026-12-20T00:00:00.000Z'),
      }),
    });
    harness.gateway.parseConfirmation.mockReturnValue(declined());

    await harness.confirmations.handleConfirmation({}, PRICED_AT);

    expect(subscriptionUpdateData(harness.tx)).toMatchObject({
      status: 'paused',
      recontractClaimedAt: null,
    });
  });
});

describe('Período pagado — cambio agendado y bloqueo compartido', () => {
  const periodCharge = (overrides: Row = {}) =>
    chargeRow({
      quote_id: null,
      to_plan_id: null,
      period_id: 'period-1',
      period_starts_at: CYCLE_START,
      period_ends_at: CYCLE_END,
      amount_minor: 49_900n,
      ...overrides,
    });

  it('un descenso agendado mientras esperaba sobrevive al cobro', async () => {
    const harness = buildHarness({
      charge: periodCharge(),
      subscription: lockedSubscription({
        subscription_status: 'pending_payment',
        pending_plan_id: 'free',
        pending_plan_effective_at: CYCLE_END,
      }),
      period: { period_status: 'pending' },
    });
    harness.gateway.parseConfirmation.mockReturnValue(
      confirmation({ amountMinor: 49_900n }),
    );

    await harness.confirmations.handleConfirmation({}, PRICED_AT);

    const data = subscriptionUpdateData(harness.tx);
    expect(data.planId).toBe('basic');
    expect(data).not.toHaveProperty('pendingPlanId');
  });

  it('un período `skipped` no se reescribe como pagado', async () => {
    const harness = buildHarness({
      charge: periodCharge(),
      subscription: lockedSubscription({ subscription_status: 'pending_payment' }),
      period: { period_status: 'skipped' },
    });
    harness.gateway.parseConfirmation.mockReturnValue(
      confirmation({ amountMinor: 49_900n }),
    );

    await harness.confirmations.handleConfirmation({}, PRICED_AT);

    expect(harness.tx.subscriptionPeriod.update).not.toHaveBeenCalled();
    expect(harness.tx.subscription.update).not.toHaveBeenCalled();
    expect(harness.tx.establishment.update).not.toHaveBeenCalled();
  });
});
