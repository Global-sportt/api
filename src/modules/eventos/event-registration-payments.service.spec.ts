import { createHash } from 'node:crypto';
import { PaymentMethod, Prisma, RegistrationStatus } from '@prisma/client';
import type { AppConfigService, DavipayConfig } from '@/config/app-config.service';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import { MockDavipayGateway } from '@/modules/card-payments/gateway/mock-davipay.gateway';
import { EventRegistrationPaymentsService } from './event-registration-payments.service';
import type { EventRegistrationsService } from './event-registrations.service';

const REGISTRATION_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';
const ACTOR_ID = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-12-02T12:00:00.000Z');

const DAVIPAY: DavipayConfig = {
  baseUrl: 'https://gateway.test',
  checkoutScriptUrl: 'https://checkout.test/script.js',
  publicKey: 'pub_test',
  privateKey: 'priv_test',
  customerId: 'comercio-1',
  pKey: 'pkey-test',
  testMode: true,
  rejectInternational: false,
  internationalSurchargeRate: 0.008,
};

function registration(overrides: Record<string, unknown> = {}) {
  return {
    id: REGISTRATION_ID,
    amountMinor: 50000n,
    currency: 'COP',
    status: RegistrationStatus.pending_payment,
    competitionId: 'competition-1',
    ...overrides,
  };
}

function payment(overrides: Record<string, unknown> = {}) {
  return {
    id: PAYMENT_ID,
    registrationId: REGISTRATION_ID,
    reference: 'evt_fixed',
    providerSessionId: 'session-1',
    providerRef: null,
    providerTransactionId: null,
    amountMinor: 50000n,
    currency: 'COP',
    status: 'pending',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** Fila tal como la devuelve el `SELECT … FOR UPDATE` del cobro. */
function lockedPayment(overrides: Record<string, unknown> = {}) {
  return {
    id: PAYMENT_ID,
    registration_id: REGISTRATION_ID,
    status: 'pending',
    provider_transaction_id: null,
    amount_minor: 50000n,
    currency: 'COP',
    registration_status: RegistrationStatus.pending_payment,
    paid_at: null,
    ...overrides,
  };
}

/**
 * Firma del proveedor: sha256(customerId ^ pKey ^ x_ref_payco ^
 * x_transaction_id ^ x_amount ^ x_currency_code). Se calcula aquí con la misma
 * fórmula que `davipay.protocol`, así que un payload válido pasa la validación
 * real de `MockDavipayGateway` y uno manipulado no.
 */
function signatureFor(payload: Record<string, string>): string {
  return createHash('sha256')
    .update(
      [
        DAVIPAY.customerId,
        DAVIPAY.pKey,
        payload.x_ref_payco,
        payload.x_transaction_id,
        payload.x_amount,
        payload.x_currency_code,
      ].join('^'),
    )
    .digest('hex');
}

function confirmationPayload(
  overrides: Record<string, string> = {},
): Record<string, string> {
  const base: Record<string, string> = {
    x_id_invoice: 'evt_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    x_ref_payco: 'ref-1',
    x_transaction_id: 'tx-1',
    x_amount: '50000.00',
    x_currency_code: 'COP',
    x_response: 'Aceptada',
    x_test_request: 'true',
    ...overrides,
  };

  return { ...base, x_signature: signatureFor(base) };
}

function buildService(options: { withConfig?: boolean } = {}) {
  const prisma = {
    registrationPayment: {
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    registration: { update: jest.fn(), findUnique: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(async (operation: unknown): Promise<unknown> => {
      if (typeof operation === 'function') {
        return (operation as (tx: unknown) => unknown)(prisma);
      }
      return Promise.all(operation as Promise<unknown>[]);
    }),
  };
  const gateway = new MockDavipayGateway(DAVIPAY);
  jest
    .spyOn(gateway, 'createCheckoutSession')
    .mockResolvedValue({
      sessionId: 'session-new',
      checkoutScriptUrl: 'https://checkout.test/script.js',
      testMode: true,
      amountMinor: 50000n,
    });
  const config = {
    davipayConfig: options.withConfig === false ? null : DAVIPAY,
    env: { WEB_APP_URL: 'https://app.test' },
    apiPublicUrl: 'https://api.test/api/v1',
  };
  const registrations = { assertPayer: jest.fn() };
  const logger = { raw: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } };

  return {
    service: new EventRegistrationPaymentsService(
      prisma as unknown as PrismaService,
      gateway,
      config as unknown as AppConfigService,
      registrations as unknown as EventRegistrationsService,
      logger as unknown as AppLogger,
    ),
    prisma,
    gateway,
    registrations,
    logger,
    config,
  };
}

describe('EventRegistrationPaymentsService', () => {
  describe('startCard', () => {
    it('rechaza una inscripción ya confirmada', async () => {
      const { service, registrations } = buildService();
      registrations.assertPayer.mockResolvedValue(
        registration({ status: RegistrationStatus.confirmed }),
      );

      await expect(
        service.startCard(ACTOR_ID, REGISTRATION_ID),
      ).rejects.toMatchObject({ code: 'ALREADY_PAID', status: 409 });
    });

    it('rechaza una inscripción cerrada', async () => {
      const { service, registrations } = buildService();
      registrations.assertPayer.mockResolvedValue(
        registration({ status: RegistrationStatus.rejected }),
      );

      await expect(
        service.startCard(ACTOR_ID, REGISTRATION_ID),
      ).rejects.toMatchObject({ code: 'REGISTRATION_CLOSED', status: 409 });
    });

    it('rechaza una inscripción gratuita', async () => {
      const { service, registrations } = buildService();
      registrations.assertPayer.mockResolvedValue(
        registration({ amountMinor: 0n }),
      );

      await expect(
        service.startCard(ACTOR_ID, REGISTRATION_ID),
      ).rejects.toMatchObject({ code: 'REGISTRATION_FREE', status: 409 });
    });

    it('responde 503 si la pasarela no está configurada', async () => {
      const { service, registrations } = buildService({ withConfig: false });
      registrations.assertPayer.mockResolvedValue(registration());

      await expect(
        service.startCard(ACTOR_ID, REGISTRATION_ID),
      ).rejects.toMatchObject({ code: 'CARD_PAYMENTS_DISABLED', status: 503 });
    });

    it('reutiliza el intento pendiente en vez de abrir otro cobro', async () => {
      const { service, prisma, gateway, registrations } = buildService();
      registrations.assertPayer.mockResolvedValue(registration());
      prisma.registrationPayment.findFirst.mockResolvedValue(payment());

      const result = await service.startCard(ACTOR_ID, REGISTRATION_ID);

      expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
      expect(prisma.registrationPayment.create).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        paymentId: PAYMENT_ID,
        status: 'pending',
        checkout: { sessionId: 'session-1', testMode: true },
      });
    });

    it('crea la sesión con la referencia idempotente y el monto en unidades mínimas', async () => {
      const { service, prisma, gateway, registrations } = buildService();
      registrations.assertPayer.mockResolvedValue(registration());
      prisma.registrationPayment.findFirst.mockResolvedValue(null);
      prisma.registrationPayment.create.mockResolvedValue(
        payment({ providerSessionId: 'session-new' }),
      );

      const result = await service.startCard(ACTOR_ID, REGISTRATION_ID);

      expect(gateway.createCheckoutSession).toHaveBeenCalledWith({
        reference: expect.stringMatching(/^evt_[0-9a-f-]{36}$/),
        amountMinor: 50000n,
        currency: 'COP',
        description: `Inscripción ${REGISTRATION_ID}`,
        responseUrl: `https://app.test/eventos/inscripciones/${REGISTRATION_ID}`,
        confirmationUrl: 'https://api.test/api/v1/webhooks/davipay/eventos',
      });
      expect(prisma.registrationPayment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          registrationId: REGISTRATION_ID,
          providerSessionId: 'session-new',
          amountMinor: 50000n,
          currency: 'COP',
        }),
      });
      expect(result.checkout.sessionId).toBe('session-new');
      expect(result.amountMinor).toBe('50000');
    });
  });

  describe('handleConfirmation', () => {
    it('rechaza una firma inválida sin tocar la base', async () => {
      const { service, prisma } = buildService();
      const payload = confirmationPayload({ x_amount: '1.00' });
      payload.x_amount = '50000.00';

      await expect(service.handleConfirmation(payload, NOW)).rejects.toMatchObject(
        { code: 'INVALID_GATEWAY_SIGNATURE', status: 400 },
      );
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
      expect(prisma.registrationPayment.update).not.toHaveBeenCalled();
    });

    it('rechaza un payload sin referencia o transacción', async () => {
      const { service, prisma } = buildService();

      await expect(
        service.handleConfirmation(confirmationPayload({ x_id_invoice: '' }), NOW),
      ).rejects.toMatchObject({ code: 'INVALID_GATEWAY_PAYLOAD', status: 400 });
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('rechaza una transacción de pruebas en un entorno real', async () => {
      const { service, config } = buildService();
      config.davipayConfig = { ...DAVIPAY, testMode: false };

      await expect(
        service.handleConfirmation(confirmationPayload(), NOW),
      ).rejects.toMatchObject({ code: 'GATEWAY_TEST_TRANSACTION', status: 400 });
    });

    it('responde 503 sin pasarela configurada', async () => {
      const { service, prisma } = buildService({ withConfig: false });

      await expect(
        service.handleConfirmation(confirmationPayload(), NOW),
      ).rejects.toMatchObject({ code: 'CARD_PAYMENTS_DISABLED', status: 503 });
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('no acepta una referencia de reserva: cada concepto cierra sus cobros', async () => {
      const { service, prisma } = buildService();

      await expect(
        service.handleConfirmation(
          confirmationPayload({ x_id_invoice: 'cp_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }),
          NOW,
        ),
      ).rejects.toMatchObject({ code: 'REGISTRATION_PAYMENT_NOT_FOUND', status: 404 });
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
      expect(prisma.registration.update).not.toHaveBeenCalled();
    });

    it('no encuentra una referencia desconocida', async () => {
      const { service, prisma } = buildService();
      prisma.$queryRaw.mockResolvedValue([]);

      await expect(
        service.handleConfirmation(confirmationPayload(), NOW),
      ).rejects.toMatchObject({ code: 'REGISTRATION_PAYMENT_NOT_FOUND', status: 404 });
      expect(prisma.registrationPayment.update).not.toHaveBeenCalled();
    });

    it('confirma la inscripción y marca el cobro como pagado', async () => {
      const { service, prisma } = buildService();
      prisma.$queryRaw
        .mockResolvedValueOnce([lockedPayment()])
        .mockResolvedValueOnce([
          { id: REGISTRATION_ID, status: RegistrationStatus.pending_payment, paid_at: null },
        ]);

      const result = await service.handleConfirmation(confirmationPayload(), NOW);

      expect(prisma.registration.update).toHaveBeenCalledWith({
        where: { id: REGISTRATION_ID },
        data: {
          status: RegistrationStatus.confirmed,
          paymentMethod: PaymentMethod.card,
          paidAt: NOW,
        },
      });
      expect(prisma.registrationPayment.update).toHaveBeenCalledWith({
        where: { id: PAYMENT_ID },
        data: {
          providerRef: 'ref-1',
          providerTransactionId: 'tx-1',
          status: 'paid',
        },
      });
      expect(result).toEqual({
        reference: 'evt_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        paymentStatus: 'paid',
        registrationStatus: RegistrationStatus.confirmed,
        alreadyProcessed: false,
      });
    });

    it('reconoce el reintento del webhook sin volver a escribir', async () => {
      const { service, prisma } = buildService();
      prisma.$queryRaw.mockResolvedValue([
        lockedPayment({
          status: 'paid',
          provider_transaction_id: 'tx-1',
          registration_status: RegistrationStatus.pending_payment,
        }),
      ]);
      prisma.registration.findUnique.mockResolvedValue({
        status: RegistrationStatus.confirmed,
      });

      const result = await service.handleConfirmation(confirmationPayload(), NOW);

      expect(result).toMatchObject({
        paymentStatus: 'paid',
        registrationStatus: RegistrationStatus.confirmed,
        alreadyProcessed: true,
      });
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      expect(prisma.registration.update).not.toHaveBeenCalled();
      expect(prisma.registrationPayment.update).not.toHaveBeenCalled();
    });

    it('serializa dos confirmaciones concurrentes de la misma transacción', async () => {
      // Simulación fiel del `FOR UPDATE`: la segunda confirmación espera a que
      // la primera haga commit y entonces ya ve la transacción registrada.
      interface SimPayment {
        id: string;
        registration_id: string;
        status: string;
        provider_transaction_id: string | null;
        amount_minor: bigint;
        currency: string;
      }
      const db: {
        payment: SimPayment;
        registration: { id: string; status: RegistrationStatus; paid_at: Date | null };
      } = {
        payment: lockedPayment() as unknown as SimPayment,
        registration: {
          id: REGISTRATION_ID,
          status: RegistrationStatus.pending_payment,
          paid_at: null,
        },
      };
      const releases: Array<() => void> = [];
      let rowLock: Promise<void> = Promise.resolve();

      interface SimPrisma {
        registrationPayment: { findFirst: jest.Mock; create: jest.Mock; update: jest.Mock };
        registration: { update: jest.Mock; findUnique: jest.Mock };
        $queryRaw: jest.Mock;
        $transaction: jest.Mock;
      }

      const prisma: SimPrisma = {
        registrationPayment: {
          findFirst: jest.fn(),
          create: jest.fn(),
          update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            db.payment = {
              ...db.payment,
              provider_transaction_id: String(data.providerTransactionId),
              status: String(data.status),
            };
            return db.payment;
          }),
        },
        registration: {
          findUnique: jest.fn(async () => ({ status: db.registration.status })),
          update: jest.fn(
            async ({ data }: { data: Record<string, unknown> }) => {
              db.registration = {
                ...db.registration,
                status: data.status as RegistrationStatus,
                paid_at: data.paidAt as Date,
              };
              return db.registration;
            },
          ),
        },
        $queryRaw: jest.fn((strings: TemplateStringsArray) => {
          if (!strings.join('?').includes('registration_payments')) {
            return Promise.resolve([{ ...db.registration }]);
          }

          const previous = rowLock;
          rowLock = new Promise<void>((resolve) => releases.push(resolve));

          return previous.then(() => [
            {
              ...db.payment,
              registration_status: db.registration.status,
              paid_at: db.registration.paid_at,
            },
          ]);
        }),
        $transaction: jest.fn(
          async (operation: (tx: SimPrisma) => Promise<unknown>) => {
            try {
              return await operation(prisma);
            } finally {
              releases.shift()?.();
            }
          },
        ),
      };
      const service = new EventRegistrationPaymentsService(
        prisma as unknown as PrismaService,
        new MockDavipayGateway(DAVIPAY),
        {
          davipayConfig: DAVIPAY,
          env: { WEB_APP_URL: 'https://app.test' },
          apiPublicUrl: 'https://api.test/api/v1',
        } as unknown as AppConfigService,
        { assertPayer: jest.fn() } as unknown as EventRegistrationsService,
        { raw: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } } as unknown as AppLogger,
      );

      const [first, second] = await Promise.all([
        service.handleConfirmation(confirmationPayload(), NOW),
        service.handleConfirmation(confirmationPayload(), NOW),
      ]);

      expect(first.alreadyProcessed).toBe(false);
      expect(second).toMatchObject({ alreadyProcessed: true, paymentStatus: 'paid' });
      expect(prisma.registration.update).toHaveBeenCalledTimes(1);
      expect(prisma.registrationPayment.update).toHaveBeenCalledTimes(1);
    });

    it('rechaza una segunda transacción sobre la misma referencia', async () => {
      const { service, prisma } = buildService();
      prisma.$queryRaw.mockResolvedValue([
        lockedPayment({ provider_transaction_id: 'tx-otra' }),
      ]);

      await expect(
        service.handleConfirmation(confirmationPayload(), NOW),
      ).rejects.toMatchObject({ code: 'REGISTRATION_REFERENCE_REUSED', status: 409 });
      expect(prisma.registrationPayment.update).not.toHaveBeenCalled();
      expect(prisma.registration.update).not.toHaveBeenCalled();
    });

    it('traduce la transacción del proveedor reutilizada por otro cobro', async () => {
      const { service, prisma } = buildService();
      prisma.$queryRaw
        .mockResolvedValueOnce([lockedPayment()])
        .mockResolvedValueOnce([
          { id: REGISTRATION_ID, status: RegistrationStatus.pending_payment, paid_at: null },
        ]);
      prisma.registrationPayment.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('unique', {
          code: 'P2002',
          clientVersion: '6.19.3',
        }),
      );

      await expect(
        service.handleConfirmation(confirmationPayload(), NOW),
      ).rejects.toMatchObject({ code: 'REGISTRATION_TRANSACTION_REUSED', status: 409 });
    });

    it('marca declinado sin confirmar la inscripción', async () => {
      const { service, prisma } = buildService();
      prisma.$queryRaw.mockResolvedValue([lockedPayment()]);

      const result = await service.handleConfirmation(
        confirmationPayload({ x_response: 'Rechazada' }),
        NOW,
      );

      expect(prisma.registrationPayment.update).toHaveBeenCalledWith({
        where: { id: PAYMENT_ID },
        data: {
          providerRef: 'ref-1',
          providerTransactionId: 'tx-1',
          status: 'declined',
        },
      });
      expect(prisma.registration.update).not.toHaveBeenCalled();
      expect(result.paymentStatus).toBe('declined');
    });

    it('no confirma cuando el monto no concilia y deja la traza del cobro', async () => {
      const { service, prisma, logger } = buildService();
      prisma.$queryRaw.mockResolvedValue([lockedPayment()]);

      const result = await service.handleConfirmation(
        confirmationPayload({ x_amount: '90000.00' }),
        NOW,
      );

      expect(prisma.registration.update).not.toHaveBeenCalled();
      expect(prisma.registrationPayment.update).toHaveBeenCalledWith({
        where: { id: PAYMENT_ID },
        data: {
          providerRef: 'ref-1',
          providerTransactionId: 'tx-1',
          status: 'pending',
        },
      });
      expect(result.paymentStatus).toBe('pending');
      expect(logger.raw.warn).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'registration_payment_amount_mismatch' }),
        'registration_payment_amount_mismatch',
      );
    });

    it('no acepta la moneda equivocada como conciliada', async () => {
      const { service, prisma } = buildService();
      prisma.$queryRaw.mockResolvedValue([lockedPayment()]);

      await service.handleConfirmation(
        confirmationPayload({ x_currency_code: 'USD' }),
        NOW,
      );

      expect(prisma.registration.update).not.toHaveBeenCalled();
    });

    it('no revive una inscripción cancelada y avisa del cobro sin conciliar', async () => {
      const { service, prisma, logger } = buildService();
      prisma.$queryRaw
        .mockResolvedValueOnce([
          lockedPayment({ registration_status: RegistrationStatus.cancelled }),
        ])
        .mockResolvedValueOnce([
          { id: REGISTRATION_ID, status: RegistrationStatus.cancelled, paid_at: null },
        ]);

      const result = await service.handleConfirmation(confirmationPayload(), NOW);

      expect(prisma.registration.update).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        paymentStatus: 'pending',
        registrationStatus: RegistrationStatus.cancelled,
      });
      expect(logger.raw.warn).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'registration_payment_unmatched' }),
        'registration_payment_unmatched',
      );
    });
  });
});
