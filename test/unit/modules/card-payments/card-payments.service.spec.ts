import {
  BookingStatus,
  CardPaymentStatus,
  PaymentMethod,
  SettlementStatus,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService } from '@/config/app-config.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  CardPaymentsService,
} from '@/modules/card-payments/card-payments.service';
import type {
  PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import { BOOKING_ID, COURT_NAME, CURRENCY, FOREIGN_CURRENCY, GATEWAY_BASE_URL, GATEWAY_CHECKOUT_SCRIPT_URL, LOCAL_API_PUBLIC_URL, LOCAL_CONFIRMATION_URL, LOCAL_WEB_APP_URL, OTHER_ESTABLISHMENT_ID, PAYMENT_ID, PLAYER_DISPLAY_NAME, PLAYER_ID, SETTLEMENT_ID } from './mocks/card-payment-fixtures';


const ESTABLISHMENT_ID = OTHER_ESTABLISHMENT_ID;
const NOW = new Date('2026-12-01T15:00:00.000Z');

interface Mocks {
  service: CardPaymentsService;
  prisma: {
    booking: { findUnique: jest.Mock };
    bookingPayment: {
      findFirst: jest.Mock;
      findMany: jest.Mock;
      create: jest.Mock;
      aggregate: jest.Mock;
    };
    settlement: { findMany: jest.Mock; groupBy: jest.Mock };
    establishment: { findUnique: jest.Mock };
    $transaction: jest.Mock;
  };
  tx: {
    $queryRaw: jest.Mock;
    booking: { update: jest.Mock; findUnique: jest.Mock };
    bookingPayment: {
      findFirst: jest.Mock;
      findMany: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
    settlement: { create: jest.Mock; update: jest.Mock; findFirst: jest.Mock };
  };
  logger: { raw: { info: jest.Mock; warn: jest.Mock } };
  gateway: {
    createCheckoutSession: jest.Mock;
    parseConfirmation: jest.Mock;
    verifyConfirmation: jest.Mock;
  };
}

function buildMocks(overrides: Partial<Record<string, unknown>> = {}): Mocks {
  const tx: Mocks['tx'] = {
    $queryRaw: jest.fn(),
    booking: { update: jest.fn(), findUnique: jest.fn() },
    bookingPayment: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    settlement: {
      create: jest.fn(),
      update: jest.fn(),
      findFirst: jest.fn(),
    },
  };

  const prisma: Mocks['prisma'] = {
    booking: { findUnique: jest.fn() },
    bookingPayment: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      aggregate: jest.fn().mockResolvedValue({ _sum: { bookingAmountMinor: 0n } }),
    },
    settlement: {
      findMany: jest.fn().mockResolvedValue([]),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    establishment: {
      findUnique: jest.fn().mockResolvedValue({ currency: CURRENCY }),
    },
    $transaction: jest.fn(async (callback: (client: unknown) => unknown) =>
      callback(tx),
    ),
  };

  // Checkout operations now use the locked transaction client.
  tx.booking.findUnique.mockImplementation((...args) => prisma.booking.findUnique(...args));
  tx.bookingPayment.findFirst.mockImplementation((...args) => prisma.bookingPayment.findFirst(...args));
  tx.bookingPayment.create.mockImplementation((...args) => prisma.bookingPayment.create(...args));

  const logger = { raw: { info: jest.fn(), warn: jest.fn() } };
  const gateway = {
    createCheckoutSession: jest.fn(),
    parseConfirmation: jest.fn(),
    verifyConfirmation: jest.fn().mockResolvedValue(undefined),
  };

  const config = {
    cardHoldTtlMs: 20 * 60 * 1000,
    cardFeeRates: {
      platformFeeRate: 0.0265,
      gatewayFeeRate: 0.0264,
      gatewayFixedFeeMinor: 690n,
      ivaRate: 0.19,
    },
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
    cardPaymentsEnabled: true,
    env: { WEB_APP_URL: LOCAL_WEB_APP_URL },
    apiPublicUrl: LOCAL_API_PUBLIC_URL,
    ...overrides,
  };

  const service = new CardPaymentsService(
    prisma as unknown as PrismaService,
    config as unknown as AppConfigService,
    logger as unknown as AppLogger,
    gateway as unknown as PaymentGateway,
  );

  return { service, prisma, tx, logger, gateway };
}

function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: BOOKING_ID,
    publicCode: 'BK0123456789ABCDEF0123',
    establishmentId: ESTABLISHMENT_ID,
    playerId: PLAYER_ID,
    status: BookingStatus.pending_payment,
    paymentMethod: PaymentMethod.card,
    totalMinor: 100_000n,
    currency: CURRENCY,
    expiresAt: new Date(NOW.getTime() + 10 * 60_000),
    ...overrides,
  };
}

function paymentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: PAYMENT_ID,
    booking_id: BOOKING_ID,
    status: CardPaymentStatus.pending,
    provider_transaction_id: null,
    total_minor: 106_827n,
    currency: CURRENCY,
    ...overrides,
  };
}

function confirmation(overrides: Record<string, unknown> = {}) {
  return {
    reference: 'cp_reference',
    providerRef: 'ref-payco',
    providerTransactionId: 'tx-1',
    status: 'approved',
    rawStatus: 'Aceptada',
    amountMinor: 106_827n,
    currency: CURRENCY,
    test: false,
    ...overrides,
  };
}

async function expectAppError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  try {
    await promise;
    throw new Error(`Se esperaba un AppError ${status} ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.getStatus()).toBe(status);
    expect(appError.code).toBe(code);
  }
}

describe('CardPaymentsService — inicio del pago', () => {
  it('rechaza la reserva de otro jugador sin revelar que existe', async () => {
    const { service, prisma } = buildMocks();
    prisma.booking.findUnique.mockResolvedValue(booking());

    await expectAppError(
      service.startForPlayer('otro-jugador', BOOKING_ID, {}, NOW),
      404,
      'BOOKING_NOT_FOUND',
    );
  });

  it('rechaza una reserva que no pertenece a la sede del path', async () => {
    const { service, prisma } = buildMocks();
    prisma.booking.findUnique.mockResolvedValue(booking());

    await expectAppError(
      service.startForTenant(PLAYER_ID, 'otra-sede', BOOKING_ID, {}, NOW),
      404,
      'BOOKING_NOT_FOUND',
    );
  });

  it('exige que la reserva se pague con tarjeta', async () => {
    const { service, prisma } = buildMocks();
    prisma.booking.findUnique.mockResolvedValue(
      booking({ paymentMethod: PaymentMethod.cash }),
    );

    await expectAppError(
      service.startForPlayer(PLAYER_ID, BOOKING_ID, {}, NOW),
      409,
      'CARD_PAYMENT_NOT_APPLICABLE',
    );
  });

  it('exige que la reserva siga pendiente de pago', async () => {
    const { service, prisma } = buildMocks();
    prisma.booking.findUnique.mockResolvedValue(
      booking({ status: BookingStatus.confirmed }),
    );

    await expectAppError(
      service.startForPlayer(PLAYER_ID, BOOKING_ID, {}, NOW),
      409,
      'BOOKING_NOT_PENDING_PAYMENT',
    );
  });

  it('rechaza un hold vencido', async () => {
    const { service, prisma } = buildMocks();
    prisma.booking.findUnique.mockResolvedValue(
      booking({ expiresAt: new Date(NOW.getTime() - 1_000) }),
    );

    await expectAppError(
      service.startForPlayer(PLAYER_ID, BOOKING_ID, {}, NOW),
      409,
      'BOOKING_HOLD_EXPIRED',
    );
  });

  it('un bloqueo de la reserva agotado responde 409 BOOKING_BUSY sin llamar a la pasarela', async () => {
    const { service, prisma, tx, gateway } = buildMocks();
    prisma.booking.findUnique.mockResolvedValue(booking());
    tx.$queryRaw.mockRejectedValue({ code: 'P2010', meta: { code: '55P03' } });

    await expectAppError(
      service.startForPlayer(PLAYER_ID, BOOKING_ID, {}, NOW),
      409,
      'BOOKING_BUSY',
    );
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('rechaza un hold sin vencimiento antes de abrir la pasarela', async () => {
    const { service, prisma, gateway } = buildMocks();
    prisma.booking.findUnique.mockResolvedValue(booking({ expiresAt: null }));
    await expectAppError(service.startForPlayer(PLAYER_ID, BOOKING_ID, {}, NOW), 409, 'BOOKING_HOLD_EXPIRED');
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('revalida el estado después de esperar el bloqueo', async () => {
    const { service, prisma, gateway } = buildMocks();
    prisma.booking.findUnique.mockResolvedValueOnce(booking()).mockResolvedValueOnce(booking({ status: BookingStatus.cancelled }));
    await expectAppError(service.startForPlayer(PLAYER_ID, BOOKING_ID, {}, NOW), 409, 'BOOKING_NOT_PENDING_PAYMENT');
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('no entrega el checkout si vence durante la llamada al proveedor', async () => {
    const { service, prisma, gateway } = buildMocks();
    const row = booking();
    prisma.booking.findUnique.mockResolvedValue(row);
    gateway.createCheckoutSession.mockResolvedValue({ sessionId: PAYMENT_ID });
    const clock = jest.fn().mockReturnValueOnce(NOW).mockReturnValue(row.expiresAt);
    await expectAppError(service.startForPlayer(PLAYER_ID, BOOKING_ID, {}, clock), 409, 'BOOKING_HOLD_EXPIRED');
    expect(prisma.bookingPayment.create).not.toHaveBeenCalled();
  });

  it('rechaza tarjetas internacionales cuando el interruptor está activo', async () => {
    const { service, prisma } = buildMocks();
    prisma.booking.findUnique.mockResolvedValue(booking());

    await expectAppError(
      service.startForPlayer(
        PLAYER_ID,
        BOOKING_ID,
        { cardOrigin: 'international' },
        NOW,
      ),
      422,
      'INTERNATIONAL_CARDS_REJECTED',
    );
  });

  it('reutiliza la sesión viva en lugar de crear otro cobro', async () => {
    const { service, prisma, gateway } = buildMocks();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.bookingPayment.findFirst.mockResolvedValue({
      id: PAYMENT_ID,
      reference: 'cp_existing',
      checkoutSessionId: 'session-1',
    });

    const started = await service.startForPlayer(PLAYER_ID, BOOKING_ID, {}, NOW);

    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
    expect(prisma.bookingPayment.create).not.toHaveBeenCalled();
    expect(started).toMatchObject({
      paymentId: PAYMENT_ID,
      reference: 'cp_existing',
      bookingAmountMinor: '100000',
      platformFeeMinor: '2650',
      gatewayFeeEstimatedMinor: '4177',
      totalMinor: '106827',
      internationalCardsAllowed: false,
      checkout: { sessionId: 'session-1', testMode: true },
    });
  });

  it('no devuelve una sesión previa si vence durante su consulta', async () => {
    const { service, prisma, gateway } = buildMocks();
    const row = booking();
    prisma.booking.findUnique.mockResolvedValue(row);
    prisma.bookingPayment.findFirst.mockResolvedValue({ id: PAYMENT_ID, reference: PAYMENT_ID, checkoutSessionId: PAYMENT_ID });
    const clock = jest.fn().mockReturnValueOnce(NOW).mockReturnValue(row.expiresAt);
    await expectAppError(service.startForPlayer(PLAYER_ID, BOOKING_ID, {}, clock), 409, 'BOOKING_HOLD_EXPIRED');
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('crea la sesión en la pasarela y persiste el desglose completo', async () => {
    const { service, prisma, gateway } = buildMocks();
    prisma.booking.findUnique.mockResolvedValue(booking());
    gateway.createCheckoutSession.mockResolvedValue({ sessionId: 'session-2' });
    prisma.bookingPayment.create.mockResolvedValue({
      id: PAYMENT_ID,
      reference: 'cp_nueva',
    });

    const started = await service.startForPlayer(PLAYER_ID, BOOKING_ID, {}, NOW);

    expect(gateway.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({
        amountMinor: 106_827n,
        currency: CURRENCY,
        confirmationUrl: LOCAL_CONFIRMATION_URL,
        responseUrl: `http://localhost:5173/reservas/${BOOKING_ID}`,
      }),
    );
    expect(prisma.bookingPayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        bookingId: BOOKING_ID,
        establishmentId: ESTABLISHMENT_ID,
        currency: CURRENCY,
        bookingAmountMinor: 100_000n,
        platformFeeMinor: 2_650n,
        gatewayFeeEstimatedMinor: 4_177n,
        totalMinor: 106_827n,
        checkoutSessionId: 'session-2',
      }),
      select: { id: true, reference: true },
    });
    expect(started.totalMinor).toBe('106827');
  });
});

describe('CardPaymentsService — confirmación del gateway', () => {
  it('rechaza una transacción de pruebas en un entorno real', async () => {
    const { service, gateway } = buildMocks({
      davipayConfig: {
        baseUrl: GATEWAY_BASE_URL,
        checkoutScriptUrl: GATEWAY_CHECKOUT_SCRIPT_URL,
        publicKey: 'pub',
        privateKey: 'priv',
        customerId: 'customer',
        pKey: 'pkey',
        testMode: false,
        rejectInternational: false,
        internationalSurchargeRate: 0.008,
      },
    });
    gateway.parseConfirmation.mockReturnValue(confirmation({ test: true }));

    await expectAppError(
      service.handleConfirmation({}, NOW),
      400,
      'GATEWAY_TEST_TRANSACTION',
    );
  });

  it('no aplica un resultado que la pasarela no autentica', async () => {
    const { service, gateway, prisma, tx } = buildMocks();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    gateway.verifyConfirmation.mockRejectedValueOnce(
      new AppError(
        502,
        'GATEWAY_VERIFICATION_UNAVAILABLE',
        'No se pudo autenticar el resultado con la pasarela.',
        { retryable: true },
      ),
    );

    await expectAppError(
      service.handleConfirmation({}, NOW),
      502,
      'GATEWAY_VERIFICATION_UNAVAILABLE',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.bookingPayment.update).not.toHaveBeenCalled();
    expect(tx.booking.update).not.toHaveBeenCalled();
  });

  it('rechaza con 409 la confirmación que la pasarela contradice', async () => {
    const { service, gateway, prisma } = buildMocks();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    gateway.verifyConfirmation.mockRejectedValueOnce(
      new AppError(
        409,
        'GATEWAY_VERIFICATION_MISMATCH',
        'La pasarela no confirma la transacción recibida.',
        { field: 'x_id_invoice' },
      ),
    );

    await expectAppError(
      service.handleConfirmation({}, NOW),
      409,
      'GATEWAY_VERIFICATION_MISMATCH',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('verifica con la pasarela antes de abrir la transacción', async () => {
    const { service, gateway, prisma, tx } = buildMocks();
    const parsed = confirmation();
    gateway.parseConfirmation.mockReturnValue(parsed);
    tx.$queryRaw
      .mockResolvedValueOnce([paymentRow()])
      .mockResolvedValueOnce([
        {
          id: BOOKING_ID,
          status: BookingStatus.pending_payment,
          expires_at: new Date(NOW.getTime() + 5 * 60_000),
        },
      ]);

    await service.handleConfirmation({}, NOW);

    expect(gateway.verifyConfirmation).toHaveBeenCalledWith(parsed);
    expect(
      gateway.verifyConfirmation.mock.invocationCallOrder[0],
    ).toBeLessThan(prisma.$transaction.mock.invocationCallOrder[0]);
  });

  it('no procesa una referencia desconocida', async () => {
    const { service, gateway, tx } = buildMocks();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw.mockResolvedValue([]);

    await expectAppError(
      service.handleConfirmation({}, NOW),
      404,
      'PAYMENT_NOT_FOUND',
    );
  });

  it('reconoce un reintento de la misma transacción sin volver a escribir', async () => {
    const { service, gateway, tx } = buildMocks();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw.mockResolvedValue([
      paymentRow({
        status: CardPaymentStatus.paid,
        provider_transaction_id: 'tx-1',
      }),
    ]);
    tx.booking.findUnique.mockResolvedValue({
      status: BookingStatus.confirmed,
    });

    const result = await service.handleConfirmation({}, NOW);

    expect(result).toEqual({
      reference: 'cp_reference',
      paymentStatus: CardPaymentStatus.paid,
      bookingStatus: BookingStatus.confirmed,
      alreadyProcessed: true,
    });
    expect(tx.bookingPayment.update).not.toHaveBeenCalled();
  });

  it('rechaza una segunda transacción sobre la misma referencia', async () => {
    const { service, gateway, tx } = buildMocks();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw.mockResolvedValue([
      paymentRow({ provider_transaction_id: 'tx-otra' }),
    ]);

    await expectAppError(
      service.handleConfirmation({}, NOW),
      409,
      'PAYMENT_REFERENCE_REUSED',
    );
  });

  it('marca paid_unmatched cuando el monto no reconcilia', async () => {
    const { service, gateway, tx, logger } = buildMocks();
    gateway.parseConfirmation.mockReturnValue(
      confirmation({ amountMinor: 90_000n }),
    );
    tx.$queryRaw.mockResolvedValue([paymentRow()]);

    const result = await service.handleConfirmation({}, NOW);

    expect(result.paymentStatus).toBe(CardPaymentStatus.paid_unmatched);
    expect(tx.booking.update).not.toHaveBeenCalled();
    expect(logger.raw.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'card_payment_amount_mismatch' }),
      'card_payment_amount_mismatch',
    );
  });

  it('confirma la reserva viva y deja el pago en paid', async () => {
    const { service, gateway, tx } = buildMocks();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw
      .mockResolvedValueOnce([paymentRow()])
      .mockResolvedValueOnce([
        {
          id: BOOKING_ID,
          status: BookingStatus.pending_payment,
          expires_at: new Date(NOW.getTime() + 5 * 60_000),
        },
      ]);

    const result = await service.handleConfirmation({}, NOW);

    expect(tx.booking.update).toHaveBeenCalledWith({
      where: { id: BOOKING_ID },
      data: { status: BookingStatus.confirmed },
    });
    expect(tx.bookingPayment.update).toHaveBeenCalledWith({
      where: { id: PAYMENT_ID },
      data: expect.objectContaining({
        status: CardPaymentStatus.paid,
        providerTransactionId: 'tx-1',
        approvedAt: NOW,
      }),
    });
    expect(result).toEqual({
      reference: 'cp_reference',
      paymentStatus: CardPaymentStatus.paid,
      bookingStatus: BookingStatus.confirmed,
      alreadyProcessed: false,
    });
  });

  it('no revive una reserva cancelada: el pago queda como paid_unmatched', async () => {
    const { service, gateway, tx } = buildMocks();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw
      .mockResolvedValueOnce([paymentRow()])
      .mockResolvedValueOnce([
        {
          id: BOOKING_ID,
          status: BookingStatus.cancelled,
          expires_at: null,
        },
      ]);

    const result = await service.handleConfirmation({}, NOW);

    expect(tx.booking.update).not.toHaveBeenCalled();
    expect(result.paymentStatus).toBe(CardPaymentStatus.paid_unmatched);
    expect(result.bookingStatus).toBe(BookingStatus.cancelled);
  });

  it('no revive un hold vencido aunque el importe coincida', async () => {
    const { service, gateway, tx } = buildMocks();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw
      .mockResolvedValueOnce([paymentRow()])
      .mockResolvedValueOnce([
        {
          id: BOOKING_ID,
          status: BookingStatus.pending_payment,
          expires_at: new Date(NOW.getTime() - 1_000),
        },
      ]);

    const result = await service.handleConfirmation({}, NOW);

    expect(result.paymentStatus).toBe(CardPaymentStatus.paid_unmatched);
  });

  it('mide el hold con el reloj posterior a la validación del proveedor', async () => {
    // El hallazgo: el `now` se capturaba al entrar, pero `verifyConfirmation`
    // puede tardar hasta su timeout. Un hold que vencía durante esa espera se
    // confirmaba igual; ahora el vencimiento se mira con el reloj de después.
    const { service, gateway, tx } = buildMocks();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw
      .mockResolvedValueOnce([paymentRow()])
      .mockResolvedValueOnce([
        {
          id: BOOKING_ID,
          status: BookingStatus.pending_payment,
          expires_at: NOW,
        },
      ]);

    const afterValidation = new Date(NOW.getTime() + 30_000);
    const result = await service.handleConfirmation({}, () => afterValidation);

    expect(tx.booking.update).not.toHaveBeenCalled();
    expect(result.paymentStatus).toBe(CardPaymentStatus.paid_unmatched);
    expect(tx.bookingPayment.update).toHaveBeenCalledWith({
      where: { id: PAYMENT_ID },
      data: expect.objectContaining({ approvedAt: afterValidation }),
    });
  });

  it('lee el reloj después de bloquear la reserva, no al entrar', async () => {
    const { service, gateway, tx } = buildMocks();
    gateway.parseConfirmation.mockReturnValue(confirmation());
    tx.$queryRaw
      .mockResolvedValueOnce([paymentRow()])
      .mockResolvedValueOnce([
        {
          id: BOOKING_ID,
          status: BookingStatus.pending_payment,
          expires_at: null,
        },
      ]);
    const clock = jest.fn(() => NOW);

    await service.handleConfirmation({}, clock);

    expect(clock.mock.invocationCallOrder[0]).toBeGreaterThan(
      tx.$queryRaw.mock.invocationCallOrder[1],
    );
  });

  it('no concilia un aviso sin importe ni moneda aunque la reserva esté viva', async () => {
    const { service, gateway, tx } = buildMocks();
    gateway.parseConfirmation.mockReturnValue(
      confirmation({ amountMinor: null, currency: null }),
    );
    tx.$queryRaw.mockResolvedValue([paymentRow()]);

    const result = await service.handleConfirmation({}, NOW);

    expect(result.paymentStatus).toBe(CardPaymentStatus.paid_unmatched);
    expect(tx.booking.update).not.toHaveBeenCalled();
  });

  it('no concilia el importe correcto en otra moneda', async () => {
    const { service, gateway, tx } = buildMocks();
    gateway.parseConfirmation.mockReturnValue(confirmation({ currency: FOREIGN_CURRENCY }));
    tx.$queryRaw.mockResolvedValue([paymentRow()]);

    const result = await service.handleConfirmation({}, NOW);

    expect(result.paymentStatus).toBe(CardPaymentStatus.paid_unmatched);
    expect(tx.booking.update).not.toHaveBeenCalled();
  });

  it('marca paid_unmatched un cobro de 50 000 COP contra un pago de 49 000 COP', async () => {
    const { service, gateway, tx } = buildMocks();
    gateway.parseConfirmation.mockReturnValue(
      confirmation({ amountMinor: 50_000n, currency: CURRENCY }),
    );
    tx.$queryRaw.mockResolvedValue([paymentRow({ total_minor: 49_000n })]);

    const result = await service.handleConfirmation({}, NOW);

    expect(result.paymentStatus).toBe(CardPaymentStatus.paid_unmatched);
    expect(tx.booking.update).not.toHaveBeenCalled();
  });

  it('deja el pago en declined sin tocar la reserva', async () => {
    const { service, gateway, tx } = buildMocks();
    gateway.parseConfirmation.mockReturnValue(
      confirmation({ status: 'declined', rawStatus: 'Rechazada' }),
    );
    tx.$queryRaw.mockResolvedValue([paymentRow()]);

    const result = await service.handleConfirmation({}, NOW);

    expect(result.paymentStatus).toBe(CardPaymentStatus.declined);
    expect(tx.booking.update).not.toHaveBeenCalled();
    expect(tx.bookingPayment.update).toHaveBeenCalledWith({
      where: { id: PAYMENT_ID },
      data: expect.objectContaining({ approvedAt: null }),
    });
  });
});

describe('CardPaymentsService — libro y liquidaciones', () => {
  it('expone el desglose con montos string y filtros de liquidación', async () => {
    const { service, prisma } = buildMocks();
    prisma.bookingPayment.findMany.mockResolvedValue([
      {
        id: PAYMENT_ID,
        reference: 'cp_reference',
        status: CardPaymentStatus.paid,
        providerStatus: 'Aceptada',
        currency: CURRENCY,
        bookingAmountMinor: 100_000n,
        platformFeeMinor: 2_650n,
        gatewayFeeEstimatedMinor: 4_177n,
        gatewayFeeReportedMinor: 410_000n,
        totalMinor: 106_827n,
        approvedAt: NOW,
        createdAt: NOW,
        booking: {
          id: BOOKING_ID,
          publicCode: 'BK1',
          startsAt: NOW,
          endsAt: NOW,
          status: BookingStatus.confirmed,
          space: { name: COURT_NAME },
          player: { profile: { displayName: PLAYER_DISPLAY_NAME } },
        },
        settlement: {
          id: SETTLEMENT_ID,
          status: SettlementStatus.pending,
          reference: null,
          paidAt: null,
        },
      },
    ]);

    const ledger = await service.list(ESTABLISHMENT_ID, {
      status: CardPaymentStatus.paid,
      settlement: 'pending',
    });

    expect(prisma.bookingPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          establishmentId: ESTABLISHMENT_ID,
          status: CardPaymentStatus.paid,
          settlementId: null,
        },
      }),
    );
    expect(ledger.entries[0]).toMatchObject({
      totalMinor: '106827',
      gatewayFeeReportedMinor: '410000',
      booking: { spaceName: COURT_NAME, playerName: PLAYER_DISPLAY_NAME },
    });
    expect(ledger.totals).toEqual({
      pendingMinor: '0',
      unmatchedMinor: '0',
      settledMinor: '0',
      paidOutMinor: '0',
      currency: CURRENCY,
    });
  });

  it('filtra los pagos ya pagados a la sede sin tocar los pendientes', async () => {
    const { service, prisma } = buildMocks();
    prisma.settlement.groupBy.mockResolvedValue([
      { status: SettlementStatus.paid, _sum: { amountMinor: 500_000n } },
    ]);

    await service.list(ESTABLISHMENT_ID, { settlement: 'paid' });

    expect(prisma.bookingPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          establishmentId: ESTABLISHMENT_ID,
          settlement: { is: { status: SettlementStatus.paid } },
        },
      }),
    );
  });

  it('no crea una liquidación vacía', async () => {
    const { service, tx } = buildMocks();
    tx.bookingPayment.findMany.mockResolvedValue([]);

    await expectAppError(
      service.createSettlement(PLAYER_ID, ESTABLISHMENT_ID, {}),
      409,
      'NOTHING_TO_SETTLE',
    );
  });

  it('rechaza mezclar monedas en una liquidación', async () => {
    const { service, tx } = buildMocks();
    tx.bookingPayment.findMany.mockResolvedValue([
      { id: 'p1', bookingAmountMinor: 100n, currency: CURRENCY },
      { id: 'p2', bookingAmountMinor: 200n, currency: FOREIGN_CURRENCY },
    ]);

    await expectAppError(
      service.createSettlement(PLAYER_ID, ESTABLISHMENT_ID, {}),
      409,
      'MIXED_CURRENCY_SETTLEMENT',
    );
  });

  it('agrupa los pagos por el valor de las reservas y los marca liquidados', async () => {
    const { service, tx } = buildMocks();
    tx.bookingPayment.findMany.mockResolvedValue([
      { id: 'p1', bookingAmountMinor: 100_000n, currency: CURRENCY },
      { id: 'p2', bookingAmountMinor: 50_000n, currency: CURRENCY },
    ]);
    tx.settlement.create.mockResolvedValue({
      id: SETTLEMENT_ID,
      status: SettlementStatus.pending,
      reference: null,
      amountMinor: 150_000n,
      currency: CURRENCY,
      paidAt: null,
      createdAt: NOW,
    });

    const settlement = await service.createSettlement(
      PLAYER_ID,
      ESTABLISHMENT_ID,
      {},
    );

    expect(tx.settlement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ amountMinor: 150_000n }),
      select: expect.any(Object),
    });
    expect(tx.bookingPayment.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['p1', 'p2'] } },
      data: { settlementId: SETTLEMENT_ID },
    });
    expect(settlement).toMatchObject({
      amountMinor: '150000',
      paymentCount: 2,
    });
  });

  it('no encuentra una liquidación de otra sede', async () => {
    const { service, tx } = buildMocks();
    tx.settlement.findFirst.mockResolvedValue(null);

    await expectAppError(
      service.markSettlementPaid(PLAYER_ID, ESTABLISHMENT_ID, SETTLEMENT_ID, {
        reference: 'TRF-1',
      }),
      404,
      'SETTLEMENT_NOT_FOUND',
    );
  });

  it('devuelve una liquidación ya pagada sin reescribirla', async () => {
    const { service, tx } = buildMocks();
    tx.settlement.findFirst.mockResolvedValue({
      id: SETTLEMENT_ID,
      status: SettlementStatus.paid,
      reference: 'TRF-1',
      amountMinor: 150_000n,
      currency: CURRENCY,
      paidAt: NOW,
      createdAt: NOW,
      _count: { payments: 2 },
    });

    const settlement = await service.markSettlementPaid(
      PLAYER_ID,
      ESTABLISHMENT_ID,
      SETTLEMENT_ID,
      { reference: 'TRF-2' },
      NOW,
    );

    expect(tx.settlement.update).not.toHaveBeenCalled();
    expect(settlement.reference).toBe('TRF-1');
  });

  it('guarda la fecha y la referencia bancaria al pagar', async () => {
    const { service, tx } = buildMocks();
    tx.settlement.findFirst.mockResolvedValue({
      id: SETTLEMENT_ID,
      status: SettlementStatus.pending,
      reference: null,
      amountMinor: 150_000n,
      currency: CURRENCY,
      paidAt: null,
      createdAt: NOW,
      _count: { payments: 2 },
    });
    tx.settlement.update.mockResolvedValue({
      id: SETTLEMENT_ID,
      status: SettlementStatus.paid,
      reference: 'TRF-1',
      amountMinor: 150_000n,
      currency: CURRENCY,
      paidAt: NOW,
      createdAt: NOW,
      _count: { payments: 2 },
    });

    const settlement = await service.markSettlementPaid(
      PLAYER_ID,
      ESTABLISHMENT_ID,
      SETTLEMENT_ID,
      { reference: '  TRF-1  ' },
      NOW,
    );

    expect(tx.settlement.update).toHaveBeenCalledWith({
      where: { id: SETTLEMENT_ID },
      data: { status: SettlementStatus.paid, reference: 'TRF-1', paidAt: NOW },
      select: expect.any(Object),
    });
    expect(settlement).toMatchObject({
      status: SettlementStatus.paid,
      reference: 'TRF-1',
      paidAt: NOW.toISOString(),
      paymentCount: 2,
    });
  });

  it('lista las liquidaciones con montos string y conteo de pagos', async () => {
    const { service, prisma } = buildMocks();
    prisma.settlement.findMany.mockResolvedValue([
      {
        id: SETTLEMENT_ID,
        status: SettlementStatus.pending,
        reference: null,
        amountMinor: 150_000n,
        currency: CURRENCY,
        paidAt: null,
        createdAt: NOW,
        _count: { payments: 2 },
      },
    ]);

    const settlements = await service.listSettlements(ESTABLISHMENT_ID);

    expect(settlements).toEqual([
      {
        id: SETTLEMENT_ID,
        status: SettlementStatus.pending,
        reference: null,
        amountMinor: '150000',
        currency: CURRENCY,
        paidAt: null,
        createdAt: NOW.toISOString(),
        paymentCount: 2,
      },
    ]);
  });
});

describe('CardPaymentsService — pasarela deshabilitada', () => {
  it('responde 503 cuando el pago con tarjeta está apagado', async () => {
    const { service, prisma } = buildMocks({
      cardPaymentsEnabled: false,
      davipayConfig: null,
    });
    prisma.booking.findUnique.mockResolvedValue(booking());

    await expectAppError(
      service.startForPlayer(PLAYER_ID, BOOKING_ID, {}, NOW),
      503,
      'CARD_PAYMENTS_DISABLED',
    );
  });
});
