import { createHash } from 'node:crypto';
import { AppError } from '@/common/errors/app-error';
import { PaymentMethod, Prisma, RegistrationStatus } from '@prisma/client';
import type {
  AppConfigService,
  DavipayConfig,
} from '@/config/app-config.service';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  MockDavipayGateway,
} from '@/modules/card-payments/gateway/mock-davipay.gateway';
import type {
  RegistrationCardPaymentResponseDto,
} from '@/modules/eventos/dto/registration.dto';
import {
  EventRegistrationPaymentsService,
} from '@/modules/eventos/event-registration-payments.service';
import type {
  EventRegistrationsService,
} from '@/modules/eventos/event-registrations.service';

const REGISTRATION_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';
const ACTOR_ID = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-12-02T12:00:00.000Z');

const DAVIPAY: DavipayConfig = {
  baseUrl: 'https://gateway.test',
  validationBaseUrl: null,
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
    provider_session_id: 'session-1',
    provider_ref: null,
    provider_transaction_id: null,
    amount_minor: 50000n,
    currency: 'COP',
    registration_status: RegistrationStatus.pending_payment,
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

function buildService(
  options: { withConfig?: boolean; enabled?: boolean; davipay?: DavipayConfig } = {},
) {
  const davipay = options.davipay ?? DAVIPAY;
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
  const gateway = new MockDavipayGateway(davipay);
  jest
    .spyOn(gateway, 'createCheckoutSession')
    .mockResolvedValue({
      sessionId: 'session-new',
      checkoutScriptUrl: 'https://checkout.test/script.js',
      testMode: true,
      amountMinor: 50000n,
    });
  const config = {
    davipayConfig: options.withConfig === false ? null : davipay,
    cardPaymentsEnabled: options.withConfig !== false && options.enabled !== false,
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

    it('toma el candado con la UUID canónica, sin distinguir mayúsculas', async () => {
      // El hallazgo: `hashtext` distingue mayúsculas, así que `A1B2…` y
      // `a1b2…` tomaban candados distintos y dos cobros de la misma inscripción
      // no se serializaban. La clave se calcula sobre la forma canónica.
      const { service, prisma, registrations } = buildService();
      registrations.assertPayer.mockResolvedValue(registration());
      prisma.$queryRaw.mockResolvedValue([]);
      prisma.registrationPayment.findFirst.mockResolvedValue(null);
      prisma.registrationPayment.create.mockResolvedValue(
        payment({ providerSessionId: null }),
      );

      await service.startCard(ACTOR_ID, REGISTRATION_ID.toUpperCase());

      const [strings] = prisma.$queryRaw.mock.calls[0] as [
        TemplateStringsArray,
        ...unknown[],
      ];
      const sql = strings.join('?');
      expect(sql).toContain('hashtext');
      // El `::uuid` normaliza la caja antes de calcular la clave del candado.
      expect(sql).toContain('::uuid::text');
    });

    it('responde 503 si la pasarela no está configurada', async () => {
      const { service, registrations } = buildService({ withConfig: false });
      registrations.assertPayer.mockResolvedValue(registration());

      await expect(
        service.startCard(ACTOR_ID, REGISTRATION_ID),
      ).rejects.toMatchObject({ code: 'CARD_PAYMENTS_DISABLED', status: 503 });
    });

    it('responde 503 si DAVIPAY_ENABLED está apagado aunque las llaves existan', async () => {
      const { service, prisma, gateway, registrations } = buildService({
        enabled: false,
      });
      registrations.assertPayer.mockResolvedValue(registration());

      await expect(
        service.startCard(ACTOR_ID, REGISTRATION_ID),
      ).rejects.toMatchObject({ code: 'CARD_PAYMENTS_DISABLED', status: 503 });

      // El interruptor se comprueba antes de reclamar el cobro: sin fila ni
      // llamada a la pasarela.
      expect(prisma.registrationPayment.create).not.toHaveBeenCalled();
      expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
    });

    it('no reclama ni abre checkout real sin base de validación', async () => {
      // El hallazgo: con claves reales y sin `DAVIPAY_VALIDATION_BASE_URL` el
      // cliente pagaba y el webhook no podía autenticar el resultado. Falla
      // antes de reclamar el intento, así que no deja una fila `pending`.
      const { service, prisma, gateway, registrations } = buildService({
        davipay: { ...DAVIPAY, testMode: false, validationBaseUrl: null },
      });
      registrations.assertPayer.mockResolvedValue(registration());

      await expect(
        service.startCard(ACTOR_ID, REGISTRATION_ID),
      ).rejects.toMatchObject({
        code: 'GATEWAY_VALIDATION_UNCONFIGURED',
        status: 503,
      });

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.registrationPayment.create).not.toHaveBeenCalled();
      expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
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

    it('crea el intento antes del checkout y guarda la sesión en la misma fila', async () => {
      const { service, prisma, gateway, registrations } = buildService();
      registrations.assertPayer.mockResolvedValue(registration());
      prisma.registrationPayment.findFirst.mockResolvedValue(null);
      prisma.registrationPayment.create.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) =>
          payment({ ...data, providerSessionId: null }),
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
      // La fila nace sin sesión: el reclamo existe antes de llamar al proveedor.
      expect(prisma.registrationPayment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          registrationId: REGISTRATION_ID,
          amountMinor: 50000n,
          currency: 'COP',
        }),
      });
      const created = prisma.registrationPayment.create.mock.calls[0][0].data;
      expect(created.providerSessionId).toBeUndefined();
      expect(
        prisma.registrationPayment.create.mock.invocationCallOrder[0],
      ).toBeLessThan(
        (gateway.createCheckoutSession as jest.Mock).mock.invocationCallOrder[0],
      );
      expect(prisma.registrationPayment.update).toHaveBeenCalledWith({
        where: { id: PAYMENT_ID },
        data: { providerSessionId: 'session-new' },
      });
      expect(result.checkout.sessionId).toBe('session-new');
      expect(result.amountMinor).toBe('50000');
    });

    it('rechaza con 409 si otro cobro de la inscripción está en vuelo', async () => {
      const { service, prisma, gateway, registrations } = buildService();
      registrations.assertPayer.mockResolvedValue(registration());
      prisma.registrationPayment.findFirst.mockResolvedValue(
        payment({ providerSessionId: null, updatedAt: new Date() }),
      );

      await expect(
        service.startCard(ACTOR_ID, REGISTRATION_ID),
      ).rejects.toMatchObject({
        code: 'REGISTRATION_PAYMENT_IN_PROGRESS',
        status: 409,
      });
      expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
      expect(prisma.registrationPayment.create).not.toHaveBeenCalled();
    });

    it('reutiliza la fila y la referencia vencida para no duplicar la factura', async () => {
      const { service, prisma, gateway, registrations } = buildService();
      registrations.assertPayer.mockResolvedValue(registration());
      prisma.registrationPayment.findFirst.mockResolvedValue(
        payment({
          providerSessionId: null,
          updatedAt: new Date(Date.now() - 10 * 60_000),
        }),
      );
      prisma.registrationPayment.update.mockResolvedValue(
        payment({ providerSessionId: null }),
      );

      await service.startCard(ACTOR_ID, REGISTRATION_ID);

      expect(prisma.registrationPayment.create).not.toHaveBeenCalled();
      expect(gateway.createCheckoutSession).toHaveBeenCalledWith(
        expect.objectContaining({ reference: 'evt_fixed' }),
      );
    });

    it('abre una sola sesión cuando dos peticiones pagan a la vez', async () => {
      // El bloqueo por inscripción serializa las transacciones: la segunda ve
      // la fila que la primera dejó con sesión y la reutiliza.
      interface SimRow {
        id: string;
        reference: string;
        providerSessionId: string | null;
        amountMinor: bigint;
        currency: string;
        status: string;
        createdAt: Date;
        updatedAt: Date;
      }
      interface SimPrisma {
        registrationPayment: {
          findFirst: jest.Mock;
          create: jest.Mock;
          update: jest.Mock;
        };
        $queryRaw: jest.Mock;
        $transaction: jest.Mock;
      }
      const state: { row: SimRow | null } = { row: null };
      let previous: Promise<void> = Promise.resolve();

      const prisma: SimPrisma = {
        registrationPayment: {
          findFirst: jest.fn(async () => state.row),
          create: jest.fn(
            async ({ data }: { data: Record<string, unknown> }): Promise<SimRow> => {
              state.row = {
                ...(data as unknown as Partial<SimRow>),
                id: PAYMENT_ID,
                status: 'pending',
                providerSessionId: null,
                createdAt: new Date(),
                updatedAt: new Date(),
              } as SimRow;
              return state.row;
            },
          ),
          update: jest.fn(
            async ({ data }: { data: Record<string, unknown> }): Promise<SimRow> => {
              state.row = { ...(state.row as SimRow), ...data } as SimRow;
              return state.row;
            },
          ),
        },
        $queryRaw: jest.fn(async () => []),
        $transaction: jest.fn(
          async (operation: (tx: unknown) => Promise<unknown>) => {
            const waitFor = previous;
            let release!: () => void;
            previous = new Promise<void>((resolve) => (release = resolve));
            await waitFor;
            try {
              return await operation(prisma);
            } finally {
              release();
            }
          },
        ),
      };
      const gateway = new MockDavipayGateway(DAVIPAY);
      const createCheckoutSession = jest
        .spyOn(gateway, 'createCheckoutSession')
        .mockImplementation(async ({ reference }) => {
          // La sesión se crea con la referencia que ya está en la fila.
          await new Promise((resolve) => setTimeout(resolve, 5));
          return {
            sessionId: `session-${reference}`,
            checkoutScriptUrl: 'https://checkout.test/script.js',
            testMode: true,
            amountMinor: 50000n,
          };
        });
      const service = new EventRegistrationPaymentsService(
        prisma as unknown as PrismaService,
        gateway,
        {
          davipayConfig: DAVIPAY,
          cardPaymentsEnabled: true,
          env: { WEB_APP_URL: 'https://app.test' },
          apiPublicUrl: 'https://api.test/api/v1',
        } as unknown as AppConfigService,
        {
          assertPayer: jest.fn().mockResolvedValue(registration()),
        } as unknown as EventRegistrationsService,
        { raw: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } } as unknown as AppLogger,
      );

      const settled = await Promise.allSettled([
        service.startCard(ACTOR_ID, REGISTRATION_ID),
        service.startCard(ACTOR_ID, REGISTRATION_ID),
      ]);

      expect(createCheckoutSession).toHaveBeenCalledTimes(1);
      expect(prisma.registrationPayment.create).toHaveBeenCalledTimes(1);

      // Uno abre el cobro y el otro recibe 409: nunca dos sesiones ni dos filas.
      const fulfilled = settled.filter(
        (result): result is PromiseFulfilledResult<RegistrationCardPaymentResponseDto> =>
          result.status === 'fulfilled',
      );
      const rejected = settled.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0].reason as { code?: string }).code).toBe(
        'REGISTRATION_PAYMENT_IN_PROGRESS',
      );

      // El reintento del que perdió reutiliza la sesión ya abierta.
      const retry = await service.startCard(ACTOR_ID, REGISTRATION_ID);
      expect(retry.checkout.sessionId).toBe(fulfilled[0].value.checkout.sessionId);
      expect(createCheckoutSession).toHaveBeenCalledTimes(1);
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

    it('un resultado no autenticado no muta el cobro y se puede reintentar', async () => {
      const { service, prisma, gateway } = buildService();
      jest
        .spyOn(gateway, 'verifyConfirmation')
        .mockRejectedValueOnce(
          new AppError(
            502,
            'GATEWAY_VERIFICATION_UNAVAILABLE',
            'No se pudo autenticar el resultado con la pasarela.',
            { retryable: true },
          ),
        );

      await expect(
        service.handleConfirmation(confirmationPayload(), NOW),
      ).rejects.toMatchObject({
        code: 'GATEWAY_VERIFICATION_UNAVAILABLE',
        status: 502,
      });
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
      expect(prisma.registrationPayment.update).not.toHaveBeenCalled();
      expect(prisma.registration.update).not.toHaveBeenCalled();
    });

    it('verifica con la pasarela antes de tocar la base', async () => {
      const { service, prisma, gateway } = buildService();
      const verify = jest.spyOn(gateway, 'verifyConfirmation');
      prisma.$queryRaw.mockResolvedValue([]);

      await expect(
        service.handleConfirmation(confirmationPayload(), NOW),
      ).rejects.toMatchObject({ code: 'REGISTRATION_PAYMENT_NOT_FOUND' });

      expect(verify).toHaveBeenCalledTimes(1);
      expect(verify.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.$queryRaw.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
      );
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
          cardPaymentsEnabled: true,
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

    it('define el caso de transacción distinta sobre un cobro pendiente', async () => {
      // Un cobro pendiente no cambia de transacción: serían dos cargos para una
      // sola factura. No se sobrescribe nada y queda para conciliación.
      const { service, prisma } = buildService();
      prisma.$queryRaw.mockResolvedValue([
        lockedPayment({ provider_transaction_id: 'tx-otra' }),
      ]);

      await expect(
        service.handleConfirmation(confirmationPayload(), NOW),
      ).rejects.toMatchObject({
        code: 'REGISTRATION_TRANSACTION_MISMATCH',
        status: 409,
      });
      expect(prisma.registrationPayment.update).not.toHaveBeenCalled();
      expect(prisma.registration.update).not.toHaveBeenCalled();
    });

    it('rechaza otra transacción sobre una referencia ya pagada', async () => {
      const { service, prisma } = buildService();
      prisma.$queryRaw.mockResolvedValue([
        lockedPayment({ status: 'paid', provider_transaction_id: 'tx-otra' }),
      ]);

      await expect(
        service.handleConfirmation(confirmationPayload(), NOW),
      ).rejects.toMatchObject({ code: 'REGISTRATION_REFERENCE_REUSED', status: 409 });
      expect(prisma.registrationPayment.update).not.toHaveBeenCalled();
      expect(prisma.registration.update).not.toHaveBeenCalled();
    });

    it('confirma cuando la Aceptada llega después del aviso Pendiente', async () => {
      // El primer aviso solo guardó la transacción: el cobro sigue pendiente y
      // una aprobación posterior con la misma transacción sí cierra el pago.
      const { service, prisma } = buildService();
      prisma.$queryRaw
        .mockResolvedValueOnce([
          lockedPayment({
            status: 'pending',
            provider_ref: 'ref-1',
            provider_transaction_id: 'tx-1',
          }),
        ])
        .mockResolvedValueOnce([
          { id: REGISTRATION_ID, status: RegistrationStatus.pending_payment, paid_at: null },
        ]);

      const result = await service.handleConfirmation(confirmationPayload(), NOW);

      expect(result).toMatchObject({
        paymentStatus: 'paid',
        registrationStatus: RegistrationStatus.confirmed,
        alreadyProcessed: false,
      });
      expect(prisma.registration.update).toHaveBeenCalledWith({
        where: { id: REGISTRATION_ID },
        data: {
          status: RegistrationStatus.confirmed,
          paymentMethod: PaymentMethod.card,
          paidAt: NOW,
        },
      });
    });

    it('no confirma una Aceptada que no trae importe firmado', async () => {
      const { service, prisma } = buildService();
      prisma.$queryRaw.mockResolvedValue([lockedPayment()]);
      const payload = confirmationPayload();
      delete (payload as Record<string, string>).x_amount;
      (payload as Record<string, string>).x_signature = signatureFor({
        ...(payload as Record<string, string>),
        x_amount: '',
      });

      const result = await service.handleConfirmation(payload, NOW);

      expect(result.paymentStatus).toBe('pending');
      expect(prisma.registration.update).not.toHaveBeenCalled();
    });

    it('rechaza un cobro sin sesión de checkout solo si no concilia', async () => {
      // Sin sesión no hay checkout nuestro, pero el aviso concilia por monto y
      // moneda firmados: se confirma y queda la traza para soporte.
      const { service, prisma, logger } = buildService();
      prisma.$queryRaw
        .mockResolvedValueOnce([lockedPayment({ provider_session_id: null })])
        .mockResolvedValueOnce([
          { id: REGISTRATION_ID, status: RegistrationStatus.pending_payment, paid_at: null },
        ]);

      const result = await service.handleConfirmation(confirmationPayload(), NOW);

      expect(result.paymentStatus).toBe('paid');
      expect(logger.raw.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'registration_payment_confirmed_without_session',
        }),
        'registration_payment_confirmed_without_session',
      );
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
          {
            id: REGISTRATION_ID,
            status: RegistrationStatus.cancelled,
            payment_method: null,
            paid_at: null,
          },
        ]);

      const result = await service.handleConfirmation(confirmationPayload(), NOW);

      expect(prisma.registration.update).not.toHaveBeenCalled();
      // El cobro queda marcado para revisión, no como un intento todavía abierto.
      expect(prisma.registrationPayment.update).toHaveBeenCalledWith({
        where: { id: PAYMENT_ID },
        data: {
          providerRef: 'ref-1',
          providerTransactionId: 'tx-1',
          status: 'paid_unmatched',
        },
      });
      expect(result).toMatchObject({
        paymentStatus: 'paid_unmatched',
        registrationStatus: RegistrationStatus.cancelled,
      });
      expect(logger.raw.warn).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'registration_payment_unmatched' }),
        'registration_payment_unmatched',
      );
    });

    it('un cobro aprobado sobre una inscripción pagada a mano no concilia y avisa una sola vez', async () => {
      // El hallazgo: la inscripción ya estaba `confirmed` por un pago manual y
      // el aviso tardío de la tarjeta la daba por conciliada (cobro `paid`)
      // sin avisar. Ahora se guarda la transacción, se conserva el método y la
      // fecha originales, y el aviso sale exacto una vez aunque el proveedor
      // reintente.
      const { service, prisma, logger } = buildService();
      const manualPaidAt = new Date('2026-12-01T15:30:00.000Z');
      prisma.$queryRaw
        .mockResolvedValueOnce([
          // El `JOIN` de `lockPayment` puede traer el snapshot anterior al pago
          // manual; el aviso debe salir con el dato leído bajo el `FOR UPDATE`.
          lockedPayment({
            registration_status: RegistrationStatus.pending_payment,
          }),
        ])
        .mockResolvedValueOnce([
          {
            id: REGISTRATION_ID,
            status: RegistrationStatus.confirmed,
            payment_method: PaymentMethod.cash,
            paid_at: manualPaidAt,
          },
        ]);

      const result = await service.handleConfirmation(confirmationPayload(), NOW);

      // La inscripción pagada a mano no se reescribe: método, fecha e importe
      // siguen siendo los del pago manual.
      expect(prisma.registration.update).not.toHaveBeenCalled();
      // El cobro queda marcado para revisión con la traza de la transacción.
      expect(prisma.registrationPayment.update).toHaveBeenCalledWith({
        where: { id: PAYMENT_ID },
        data: {
          providerRef: 'ref-1',
          providerTransactionId: 'tx-1',
          status: 'paid_unmatched',
        },
      });
      expect(result).toMatchObject({
        paymentStatus: 'paid_unmatched',
        registrationStatus: RegistrationStatus.confirmed,
        alreadyProcessed: false,
      });
      expect(logger.raw.warn).toHaveBeenCalledTimes(1);
      expect(logger.raw.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'registration_payment_unmatched',
          registrationPaymentMethod: PaymentMethod.cash,
          registrationPaidAt: manualPaidAt.toISOString(),
          amountMinor: '50000',
          providerTransactionId: 'tx-1',
        }),
        'registration_payment_unmatched',
      );

      // Reintento del proveedor: `paid_unmatched` es final, así que el aviso no
      // se repite ni se reescribe nada.
      prisma.registrationPayment.update.mockClear();
      prisma.$queryRaw.mockResolvedValueOnce([
        lockedPayment({
          registration_status: RegistrationStatus.confirmed,
          status: 'paid_unmatched',
          provider_ref: 'ref-1',
          provider_transaction_id: 'tx-1',
        }),
      ]);
      prisma.registration.findUnique.mockResolvedValue({
        status: RegistrationStatus.confirmed,
      });

      const retry = await service.handleConfirmation(confirmationPayload(), NOW);

      expect(retry).toMatchObject({
        paymentStatus: 'paid_unmatched',
        registrationStatus: RegistrationStatus.confirmed,
        alreadyProcessed: true,
      });
      expect(prisma.registration.update).not.toHaveBeenCalled();
      expect(prisma.registrationPayment.update).not.toHaveBeenCalled();
      expect(logger.raw.warn).toHaveBeenCalledTimes(1);
    });

    it('emite el aviso en la primera aceptación aunque un Pendiente ya trajera la transacción', async () => {
      // El hallazgo: el aviso se deduplicaba por `provider_transaction_id`, que
      // un aviso previo `Pendiente` ya había escrito. La primera aceptación se
      // descartaba como reintento y el cobro duplicado nunca se registraba.
      const { service, prisma, logger } = buildService();
      const manualPaidAt = new Date('2026-12-01T15:30:00.000Z');
      prisma.$queryRaw
        .mockResolvedValueOnce([
          lockedPayment({
            status: 'pending',
            provider_ref: 'ref-1',
            provider_transaction_id: 'tx-1',
          }),
        ])
        .mockResolvedValueOnce([
          {
            id: REGISTRATION_ID,
            status: RegistrationStatus.confirmed,
            payment_method: PaymentMethod.cash,
            paid_at: manualPaidAt,
          },
        ]);

      const result = await service.handleConfirmation(confirmationPayload(), NOW);

      expect(result).toMatchObject({
        paymentStatus: 'paid_unmatched',
        registrationStatus: RegistrationStatus.confirmed,
        alreadyProcessed: false,
      });
      expect(prisma.registrationPayment.update).toHaveBeenCalledWith({
        where: { id: PAYMENT_ID },
        data: {
          providerRef: 'ref-1',
          providerTransactionId: 'tx-1',
          status: 'paid_unmatched',
        },
      });
      expect(logger.raw.warn).toHaveBeenCalledTimes(1);
      expect(logger.raw.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'registration_payment_unmatched',
          registrationPaymentMethod: PaymentMethod.cash,
          registrationPaidAt: manualPaidAt.toISOString(),
        }),
        'registration_payment_unmatched',
      );
    });
  });
});
