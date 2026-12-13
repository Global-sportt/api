import { RegistrationStatus } from '@prisma/client';
import type { AppConfigService } from '@/config/app-config.service';
import type { PrismaService } from '@/prisma/prisma.service';
import type { PaymentGateway } from '@/modules/card-payments/gateway/payment-gateway.types';
import { EventRegistrationPaymentsService } from './event-registration-payments.service';
import type { EventRegistrationsService } from './event-registrations.service';

const REGISTRATION_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';
const ACTOR_ID = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-12-02T12:00:00.000Z');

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
    amountMinor: 50000n,
    currency: 'COP',
    status: 'pending',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function buildService(options: { withConfig?: boolean } = {}) {
  const prisma = {
    registrationPayment: { findFirst: jest.fn(), create: jest.fn() },
  };
  const gateway: PaymentGateway = {
    createCheckoutSession: jest.fn().mockResolvedValue({
      sessionId: 'session-new',
      checkoutScriptUrl: 'https://checkout.test/script.js',
      testMode: true,
      amountMinor: 50000n,
    }),
    parseConfirmation: jest.fn(),
  };
  const config = {
    davipayConfig:
      options.withConfig === false
        ? null
        : {
            checkoutScriptUrl: 'https://checkout.test/script.js',
            testMode: true,
          },
    env: { WEB_APP_URL: 'https://app.test' },
    apiPublicUrl: 'https://api.test/api/v1',
  };
  const registrations = { assertPayer: jest.fn() };

  return {
    service: new EventRegistrationPaymentsService(
      prisma as unknown as PrismaService,
      gateway,
      config as unknown as AppConfigService,
      registrations as unknown as EventRegistrationsService,
    ),
    prisma,
    gateway,
    registrations,
  };
}

describe('EventRegistrationPaymentsService', () => {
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
