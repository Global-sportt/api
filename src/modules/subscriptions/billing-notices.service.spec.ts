import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService } from '@/config/app-config.service';
import type { MailTransport } from '@/modules/auth/services/mail-transport.service';
import type { PrismaService } from '@/prisma/prisma.service';
import { billingNotice, BillingNoticesService } from './billing-notices.service';

/**
 * Avisos de renovación y comprobantes: la decisión (`billingNotice`) es pura y
 * el envío reserva cada aviso por sede y clave antes de entregar el correo.
 */

const SUBSCRIPTION_ID = '0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b';
const VENUE = '7c9e2a10-3b4d-4f6a-8e1c-2d3f4a5b6c7d';
const NOW = new Date('2027-01-09T12:00:00.000Z');
const DAY = 86_400_000;

function contract(overrides: Record<string, unknown> = {}) {
  return {
    id: SUBSCRIPTION_ID,
    establishmentId: VENUE,
    status: 'active',
    currentPeriodEnd: new Date(NOW.getTime() + 12 * 3_600_000),
    pausedAt: null,
    coupons: [],
    planId: 'basic',
    pendingPlanId: null,
    pendingPlanEffectiveAt: null,
    cancelAtPeriodEnd: false,
    periodicity: 'monthly',
    currency: 'COP',
    priceMinor: 49_900n,
    establishment: { name: 'Sede Centro' },
    periods: [],
    charges: [],
    ...overrides,
  };
}

const period = (overrides: Record<string, unknown> = {}) => ({
  id: 'period-1',
  startsAt: new Date(NOW.getTime() + 12 * 3_600_000),
  status: 'pending',
  amountMinor: 49_900n,
  currency: 'COP',
  ...overrides,
});

describe('billingNotice — decisión del aviso', () => {
  it('avisa la suspensión reciente y calla cuando la pausa ya es vieja o falta el fin', () => {
    const pausedAt = new Date(NOW.getTime() - 3_600_000);
    expect(billingNotice(contract({ status: 'paused', pausedAt }) as never, NOW)).toEqual({
      key: 'paused:' + pausedAt.toISOString(),
      title: 'Plan suspendido',
      detail: 'La sede pasó a Free. Puedes consultar el pago pendiente para recuperar el plan.',
    });

    const oldPause = new Date(NOW.getTime() - 2 * DAY);
    expect(
      billingNotice(contract({ status: 'paused', pausedAt: oldPause }) as never, NOW),
    ).toBeNull();
    expect(
      billingNotice(
        contract({ status: 'paused', pausedAt: oldPause, currentPeriodEnd: null }) as never,
        NOW,
      ),
    ).toBeNull();
  });

  it('solo avisa contratos activos, en COP, sin baja programada y con fin de ciclo', () => {
    expect(billingNotice(contract({ currentPeriodEnd: null }) as never, NOW)).toBeNull();
    expect(billingNotice(contract({ status: 'expired' }) as never, NOW)).toBeNull();
    expect(billingNotice(contract({ cancelAtPeriodEnd: true }) as never, NOW)).toBeNull();
    expect(billingNotice(contract({ currency: 'USD' }) as never, NOW)).toBeNull();
    // A tres días del vencimiento no hay aviso todavía.
    expect(
      billingNotice(
        contract({ currentPeriodEnd: new Date(NOW.getTime() + 3 * DAY) }) as never,
        NOW,
      ),
    ).toBeNull();
  });

  it('avisa el vencimiento en menos de un día y la próxima renovación semanal', () => {
    const end = new Date(NOW.getTime() + 12 * 3_600_000);
    const soon = billingNotice(contract() as never, NOW);
    expect(soon).toMatchObject({
      key: 'tomorrow' + end.toISOString(),
      title: 'Tu plan vence en menos de un día',
    });
    expect(soon?.detail).toContain('Vencimiento el');
    expect(soon?.detail).toContain('Valor previsto');

    const weekEnd = new Date(NOW.getTime() + 6.5 * DAY);
    const week = billingNotice(contract({ currentPeriodEnd: weekEnd }) as never, NOW);
    expect(week).toMatchObject({
      key: 'week' + weekEnd.toISOString(),
      title: 'Próxima renovación',
    });
    expect(week?.detail).not.toContain('El valor anterior fue');
  });

  it('usa el plan pendiente, el cupón reservado y el precio anterior cuando corresponde', () => {
    const end = new Date(NOW.getTime() + 12 * 3_600_000);
    const withCoupon = billingNotice(
      contract({
        coupons: [{ planId: 'basic', amountMinor: 44_910n, dueAt: end }],
        priceMinor: 60_000n,
      }) as never,
      NOW,
    );
    expect(withCoupon?.detail).toContain('El valor anterior fue');

    const otherPlan = billingNotice(
      contract({
        pendingPlanId: 'premium',
        pendingPlanEffectiveAt: new Date(end.getTime() - 1000),
        coupons: [{ planId: 'basic', amountMinor: 44_910n, dueAt: end }],
      }) as never,
      NOW,
    );
    expect(otherPlan?.detail).toContain('Valor previsto');
    expect(otherPlan?.detail).not.toContain('El valor anterior fue');

    const free = billingNotice(
      contract({
        pendingPlanId: 'free',
        pendingPlanEffectiveAt: new Date(end.getTime() - 1000),
      }) as never,
      NOW,
    );
    expect(free).toBeNull();
  });

  it('durante la gracia avisa el saldo, el rechazo y el último día', () => {
    const end = new Date(NOW.getTime() - DAY);
    const base = { currentPeriodEnd: end };
    const inGrace = period({ startsAt: end });
    expect(billingNotice(contract({ ...base, periods: [] }) as never, NOW)).toBeNull();
    expect(
      billingNotice(
        contract({ ...base, periods: [period({ startsAt: new Date(end.getTime() + 1000) })] }) as never,
        NOW,
      ),
    ).toBeNull();
    expect(
      billingNotice(
        contract({ ...base, periods: [period({ startsAt: end, status: 'paid' })] }) as never,
        NOW,
      ),
    ).toBeNull();
    expect(
      billingNotice(
        contract({ ...base, periods: [period({ startsAt: end, amountMinor: 0n })] }) as never,
        NOW,
      ),
    ).toBeNull();

    const grace = billingNotice(contract({ ...base, periods: [inGrace] }) as never, NOW);
    expect(grace).toMatchObject({
      key: 'grace:' + end.toISOString(),
      title: 'Tu plan está en período de gracia',
    });
    expect(grace?.detail).toContain('Conservas los beneficios hasta el');

    const rejected = billingNotice(
      contract({
        ...base,
        periods: [inGrace],
        charges: [{ id: 'charge-1', periodId: 'period-1', status: 'declined' }],
      }) as never,
      NOW,
    );
    expect(rejected).toMatchObject({
      key: 'rejection:' + end.toISOString(),
      title: 'Pago rechazado. Tu plan sigue en gracia',
    });

    const finalEnd = new Date(NOW.getTime() - 6.5 * DAY);
    const final = billingNotice(
      contract({
        currentPeriodEnd: finalEnd,
        periods: [period({ startsAt: finalEnd, status: 'failed' })],
        charges: [{ id: 'charge-1', periodId: 'period-1', status: 'declined' }],
      }) as never,
      NOW,
    );
    expect(final).toMatchObject({
      key: 'warning:' + finalEnd.toISOString(),
      title: 'Tu período de gracia está por terminar',
    });

    // Pasado el límite de siete días no hay aviso de gracia.
    const expiredGrace = new Date(NOW.getTime() - 8 * DAY);
    expect(
      billingNotice(
        contract({
          currentPeriodEnd: expiredGrace,
          periods: [period({ startsAt: expiredGrace })],
        }) as never,
        NOW,
      ),
    ).toBeNull();
  });
});

interface Options {
  emailEnabled?: boolean;
  mailConfigured?: boolean;
  receipts?: Array<Record<string, unknown>>;
  pages?: Array<Array<Record<string, unknown>>>;
  reserved?: boolean;
  deliverError?: Error;
  claimError?: Error;
  ownersError?: number[];
  owners?: Array<{ userId: string; user: { email: string } }>;
  txCreateError?: Error;
}

function build(options: Options = {}) {
  const pages = [...(options.pages ?? [[]])];
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: SUBSCRIPTION_ID }]),
    subscriptionEvent: {
      findFirst: jest.fn().mockResolvedValue(options.reserved ? { id: 'reserved' } : null),
      create: jest.fn(async () => {
        if (options.txCreateError) throw options.txCreateError;
        return {};
      }),
    },
  };
  let ownerCalls = 0;
  const deliverStrict = jest.fn(async () => {
    if (options.deliverError) throw options.deliverError;
  });
  const prisma = {
    subscriptionCharge: { findMany: jest.fn().mockResolvedValue(options.receipts ?? []) },
    subscription: { findMany: jest.fn(async () => pages.shift() ?? []) },
    membership: {
      findMany: jest.fn(async () => {
        ownerCalls += 1;
        if (options.ownersError?.includes(ownerCalls)) throw new Error('membership down');
        return (
          options.owners ?? [{ userId: 'u1', user: { email: 'owner@example.test' } }]
        );
      }),
    },
    subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(async (callback: (client: unknown) => unknown) => {
      if (options.claimError) throw options.claimError;
      return callback(tx);
    }),
  };
  const config = {
    env: {
      SUBSCRIPTIONS_EMAIL_ENABLED: options.emailEnabled ?? true,
      WEB_APP_URL: 'https://web.test',
    },
  };
  const mail = { isConfigured: options.mailConfigured ?? true, deliverStrict };
  const logger = { raw: { info: jest.fn(), warn: jest.fn() } };
  const service = new BillingNoticesService(
    prisma as unknown as PrismaService,
    config as unknown as AppConfigService,
    mail as unknown as MailTransport,
    logger as unknown as AppLogger,
  );
  return { service, prisma, tx, deliverStrict, logger };
}

function receipt(overrides: Record<string, unknown> = {}) {
  return {
    id: 'charge-1',
    reference: 'sub_ref',
    amountMinor: 49_900n,
    currency: 'COP',
    confirmedAt: NOW,
    period: {
      startsAt: new Date('2026-12-01T00:00:00.000Z'),
      endsAt: new Date('2027-01-01T00:00:00.000Z'),
    },
    subscription: {
      id: SUBSCRIPTION_ID,
      establishmentId: VENUE,
      establishment: { name: 'Sede Centro' },
    },
    ...overrides,
  };
}

describe('BillingNoticesService — envío de avisos', () => {
  it('no consulta ni envía nada con el correo deshabilitado o sin configurar', async () => {
    const disabled = build({ emailEnabled: false, receipts: [receipt()], pages: [[contract()]] });
    await disabled.service.run(NOW);
    expect(disabled.prisma.subscriptionCharge.findMany).not.toHaveBeenCalled();
    expect(disabled.prisma.subscription.findMany).not.toHaveBeenCalled();
    expect(disabled.deliverStrict).not.toHaveBeenCalled();

    const unconfigured = build({ mailConfigured: false, receipts: [receipt()] });
    await unconfigured.service.run(NOW);
    expect(unconfigured.prisma.subscriptionCharge.findMany).not.toHaveBeenCalled();
    expect(unconfigured.deliverStrict).not.toHaveBeenCalled();
  });

  it('envía comprobantes (con y sin período) y avisos de renovación reservando cada clave', async () => {
    const { service, prisma, tx, deliverStrict } = build({
      receipts: [receipt(), receipt({ id: 'charge-2', reference: 'sub_ref_2', period: null })],
      pages: [[contract()]],
    });

    await service.run(NOW);

    expect(prisma.subscriptionCharge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: 'paid',
          confirmedAt: { gte: new Date(NOW.getTime() - DAY), lte: NOW },
        },
        take: 50,
      }),
    );
    expect(deliverStrict).toHaveBeenCalledTimes(3);
    const messages = deliverStrict.mock.calls as unknown as Array<
      [{ subject: string; text: string }]
    >;
    const titles = messages.map(([message]) => message.subject);
    expect(titles).toEqual([
      'Comprobante de pago de tu plan',
      'Comprobante de pago de tu plan',
      'Tu plan vence en menos de un día',
    ]);
    const bodies = messages.map(([message]) => message.text);
    expect(bodies[0]).toContain(' Período del ');
    expect(bodies[0]).toContain('Este comprobante no es una factura electrónica.');
    expect(bodies[1]).toContain(' Cambio de plan.');
    expect(bodies[2]).toContain('Consulta tu sede en https://web.test/panel/planes');
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
    expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subscriptionId: SUBSCRIPTION_ID,
        type: 'billing_email_reserved',
      }),
    });
    expect(prisma.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'billing_email_sent' }),
    });
    expect(prisma.subscriptionEvent.create).toHaveBeenCalledTimes(3);
  });

  it('no reenvía un aviso cuya clave ya fue reservada', async () => {
    const { service, tx, deliverStrict } = build({ reserved: true, pages: [[contract()]] });

    await service.run(NOW);

    expect(tx.subscriptionEvent.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ type: 'billing_email_reserved' }),
      }),
    );
    expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
    expect(deliverStrict).not.toHaveBeenCalled();
  });

  it('un fallo de entrega deja el aviso incierto y continúa con el lote', async () => {
    const { service, prisma, logger } = build({
      deliverError: new Error('smtp down'),
      pages: [[contract()]],
    });

    await service.run(NOW);

    expect(prisma.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'billing_email_uncertain' }),
    });
    expect(logger.raw.warn).toHaveBeenCalledWith(
      { subscriptionId: SUBSCRIPTION_ID },
      'billing_email_uncertain',
    );
  });

  it('un aviso fallido no detiene el lote y un comprobante fallido se registra', async () => {
    const receiptFailure = build({
      receipts: [receipt()],
      pages: [[contract()]],
      ownersError: [1],
    });
    await receiptFailure.service.run(NOW);
    expect(receiptFailure.logger.raw.warn).toHaveBeenCalledWith(
      { chargeId: 'charge-1' },
      'billing_receipt_failed',
    );
    expect(receiptFailure.deliverStrict).toHaveBeenCalledTimes(1);

    const noticeFailure = build({ pages: [[contract()]], claimError: new Error('lock down') });
    await noticeFailure.service.run(NOW);
    expect(noticeFailure.logger.raw.warn).toHaveBeenCalledWith(
      { subscriptionId: SUBSCRIPTION_ID },
      'billing_notification_failed',
    );
    expect(noticeFailure.deliverStrict).not.toHaveBeenCalled();
  });

  it('pagina las suscripciones de cincuenta en cincuenta', async () => {
    const rows = Array.from({ length: 50 }, (_, index) =>
      contract({ id: `sub-${String(index).padStart(3, '0')}`, currentPeriodEnd: null }),
    );
    const { service, prisma } = build({ pages: [rows, []] });

    await service.run(NOW);

    expect(prisma.subscription.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.subscription.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { gt: 'sub-049' } }),
      }),
    );
  });
});

