import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService } from '@/config/app-config.service';
import type {
  MailTransport,
} from '@/modules/auth/services/mail-transport.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  billingNotice,
  BillingNoticesService,
} from '@/modules/subscriptions/billing-notices.service';
import {
  billingReceipt,
  COUPON_BASIC_MINOR,
  noticeContract,
  noticePeriod,
  NOTICES_NOW,
  NOTICES_OWNERS,
  NOTICES_WEB_APP_URL,
  PREVIOUS_PRICE_MINOR,
} from './mocks/billing-notices.mock';
import {
  CHARGE_ROW_ID,
  DAY_MS,
  FOREIGN_CURRENCY,
  HOUR_MS,
  SECOND_CHARGE_REFERENCE,
  SECOND_CHARGE_ROW_ID,
  SUBSCRIPTION_ID,
} from './mocks/subscription-fixtures';

/**
 * Avisos de renovación y comprobantes: la decisión (`billingNotice`) es pura y
 * el envío reserva cada aviso por sede y clave antes de entregar el correo.
 */

const NOW = NOTICES_NOW;
const DAY = DAY_MS;

describe('billingNotice — decisión del aviso', () => {
  it('avisa la suspensión reciente y calla cuando la pausa ya es vieja o falta el fin', () => {
    const pausedAt = new Date(NOW.getTime() - HOUR_MS);
    expect(billingNotice(noticeContract({ status: 'paused', pausedAt }) as never, NOW)).toEqual({
      key: 'paused:' + pausedAt.toISOString(),
      title: 'Plan suspendido',
      detail: 'La sede pasó a Free. Puedes consultar el pago pendiente para recuperar el plan.',
    });

    const oldPause = new Date(NOW.getTime() - 2 * DAY);
    expect(
      billingNotice(noticeContract({ status: 'paused', pausedAt: oldPause }) as never, NOW),
    ).toBeNull();
    expect(
      billingNotice(
        noticeContract({ status: 'paused', pausedAt: oldPause, currentPeriodEnd: null }) as never,
        NOW,
      ),
    ).toBeNull();
  });

  it('solo avisa contratos activos, en COP, sin baja programada y con fin de ciclo', () => {
    expect(billingNotice(noticeContract({ currentPeriodEnd: null }) as never, NOW)).toBeNull();
    expect(billingNotice(noticeContract({ status: 'expired' }) as never, NOW)).toBeNull();
    expect(billingNotice(noticeContract({ cancelAtPeriodEnd: true }) as never, NOW)).toBeNull();
    expect(billingNotice(noticeContract({ currency: FOREIGN_CURRENCY }) as never, NOW)).toBeNull();
    // A tres días del vencimiento no hay aviso todavía.
    expect(
      billingNotice(
        noticeContract({ currentPeriodEnd: new Date(NOW.getTime() + 3 * DAY) }) as never,
        NOW,
      ),
    ).toBeNull();
  });

  it('avisa el vencimiento en menos de un día y la próxima renovación semanal', () => {
    const end = new Date(NOW.getTime() + 12 * HOUR_MS);
    const soon = billingNotice(noticeContract() as never, NOW);
    expect(soon).toMatchObject({
      key: 'tomorrow' + end.toISOString(),
      title: 'Tu plan vence en menos de un día',
    });
    expect(soon?.detail).toContain('Vencimiento el');
    expect(soon?.detail).toContain('Valor previsto');

    const weekEnd = new Date(NOW.getTime() + 6.5 * DAY);
    const week = billingNotice(noticeContract({ currentPeriodEnd: weekEnd }) as never, NOW);
    expect(week).toMatchObject({
      key: 'week' + weekEnd.toISOString(),
      title: 'Próxima renovación',
    });
    expect(week?.detail).not.toContain('El valor anterior fue');
  });

  it('usa el plan pendiente, el cupón reservado y el precio anterior cuando corresponde', () => {
    const end = new Date(NOW.getTime() + 12 * HOUR_MS);
    const withCoupon = billingNotice(
      noticeContract({
        coupons: [{ planId: 'basic', amountMinor: COUPON_BASIC_MINOR, dueAt: end }],
        priceMinor: PREVIOUS_PRICE_MINOR,
      }) as never,
      NOW,
    );
    expect(withCoupon?.detail).toContain('El valor anterior fue');

    const otherPlan = billingNotice(
      noticeContract({
        pendingPlanId: 'premium',
        pendingPlanEffectiveAt: new Date(end.getTime() - 1_000),
        coupons: [{ planId: 'basic', amountMinor: COUPON_BASIC_MINOR, dueAt: end }],
      }) as never,
      NOW,
    );
    expect(otherPlan?.detail).toContain('Valor previsto');
    expect(otherPlan?.detail).not.toContain('El valor anterior fue');

    const free = billingNotice(
      noticeContract({
        pendingPlanId: 'free',
        pendingPlanEffectiveAt: new Date(end.getTime() - 1_000),
      }) as never,
      NOW,
    );
    expect(free).toBeNull();
  });

  it('durante la gracia avisa el saldo, el rechazo y el último día', () => {
    const end = new Date(NOW.getTime() - DAY);
    const base = { currentPeriodEnd: end };
    const inGrace = noticePeriod({ startsAt: end });
    expect(billingNotice(noticeContract({ ...base, periods: [] }) as never, NOW)).toBeNull();
    expect(
      billingNotice(
        noticeContract({ ...base, periods: [noticePeriod({ startsAt: new Date(end.getTime() + 1_000) })] }) as never,
        NOW,
      ),
    ).toBeNull();
    expect(
      billingNotice(
        noticeContract({ ...base, periods: [noticePeriod({ startsAt: end, status: 'paid' })] }) as never,
        NOW,
      ),
    ).toBeNull();
    expect(
      billingNotice(
        noticeContract({ ...base, periods: [noticePeriod({ startsAt: end, amountMinor: 0n })] }) as never,
        NOW,
      ),
    ).toBeNull();

    const grace = billingNotice(noticeContract({ ...base, periods: [inGrace] }) as never, NOW);
    expect(grace).toMatchObject({
      key: 'grace:' + end.toISOString(),
      title: 'Tu plan está en período de gracia',
    });
    expect(grace?.detail).toContain('Conservas los beneficios hasta el');

    const rejected = billingNotice(
      noticeContract({
        ...base,
        periods: [inGrace],
        charges: [{ id: CHARGE_ROW_ID, periodId: inGrace.id, status: 'declined' }],
      }) as never,
      NOW,
    );
    expect(rejected).toMatchObject({
      key: 'rejection:' + end.toISOString(),
      title: 'Pago rechazado. Tu plan sigue en gracia',
    });

    const finalEnd = new Date(NOW.getTime() - 6.5 * DAY);
    const finalPeriod = noticePeriod({ startsAt: finalEnd, status: 'failed' });
    const final = billingNotice(
      noticeContract({
        currentPeriodEnd: finalEnd,
        periods: [finalPeriod],
        charges: [{ id: CHARGE_ROW_ID, periodId: finalPeriod.id, status: 'declined' }],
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
        noticeContract({
          currentPeriodEnd: expiredGrace,
          periods: [noticePeriod({ startsAt: expiredGrace })],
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
        return options.owners ?? NOTICES_OWNERS;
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
      WEB_APP_URL: NOTICES_WEB_APP_URL,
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

describe('BillingNoticesService — envío de avisos', () => {
  it('no consulta ni envía nada con el correo deshabilitado o sin configurar', async () => {
    const disabled = build({
      emailEnabled: false,
      receipts: [billingReceipt()],
      pages: [[noticeContract()]],
    });
    await disabled.service.run(NOW);
    expect(disabled.prisma.subscriptionCharge.findMany).not.toHaveBeenCalled();
    expect(disabled.prisma.subscription.findMany).not.toHaveBeenCalled();
    expect(disabled.deliverStrict).not.toHaveBeenCalled();

    const unconfigured = build({ mailConfigured: false, receipts: [billingReceipt()] });
    await unconfigured.service.run(NOW);
    expect(unconfigured.prisma.subscriptionCharge.findMany).not.toHaveBeenCalled();
    expect(unconfigured.deliverStrict).not.toHaveBeenCalled();
  });

  it('envía comprobantes (con y sin período) y avisos de renovación reservando cada clave', async () => {
    const { service, prisma, tx, deliverStrict } = build({
      receipts: [
        billingReceipt(),
        billingReceipt({
          id: SECOND_CHARGE_ROW_ID,
          reference: SECOND_CHARGE_REFERENCE,
          period: null,
        }),
      ],
      pages: [[noticeContract()]],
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
    expect(bodies[2]).toContain(`Consulta tu sede en ${NOTICES_WEB_APP_URL}/panel/planes`);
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
    const { service, tx, deliverStrict } = build({ reserved: true, pages: [[noticeContract()]] });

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
      pages: [[noticeContract()]],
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
      receipts: [billingReceipt()],
      pages: [[noticeContract()]],
      ownersError: [1],
    });
    await receiptFailure.service.run(NOW);
    expect(receiptFailure.logger.raw.warn).toHaveBeenCalledWith(
      { chargeId: CHARGE_ROW_ID },
      'billing_receipt_failed',
    );
    expect(receiptFailure.deliverStrict).toHaveBeenCalledTimes(1);

    const noticeFailure = build({ pages: [[noticeContract()]], claimError: new Error('lock down') });
    await noticeFailure.service.run(NOW);
    expect(noticeFailure.logger.raw.warn).toHaveBeenCalledWith(
      { subscriptionId: SUBSCRIPTION_ID },
      'billing_notification_failed',
    );
    expect(noticeFailure.deliverStrict).not.toHaveBeenCalled();
  });

  it('pagina las suscripciones de cincuenta en cincuenta', async () => {
    const rows = Array.from({ length: 50 }, (_, index) =>
      noticeContract({ id: `sub-${String(index).padStart(3, '0')}`, currentPeriodEnd: null }),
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

