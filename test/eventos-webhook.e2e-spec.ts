import { createHash } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  CompetitionModality,
  CompetitionStatus,
  CompetitionVisibility,
  EstablishmentStatus,
  PaymentMethod,
  RegistrationStatus,
} from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { AppConfigService } from '../src/config/app-config.service';
import {
  AUTHORIZATION_SERVICE,
  PLAN_KIND,
  type AuthorizationService,
} from '../src/common/authz/authorization.types';
import { PrismaService } from '../src/prisma/prisma.service';

jest.setTimeout(120_000);

// Valores de `test/setup-env.ts`: la pasarela corre con la firma y el parseo
// reales y solo se salta la llamada HTTP de creación de la sesión.
const CUSTOMER_ID = 'test-customer-id';
const P_KEY = 'test-p-key';
const WEBHOOK = '/api/v1/webhooks/davipay/eventos';
const SELLO = 50_000n;

/** PDP inerte: estas rutas son públicas y no pasan por Cerbos. */
function deniedPdp(): AuthorizationService {
  return {
    async can(): Promise<boolean> {
      return false;
    },
    async plan() {
      return { kind: PLAN_KIND.ALWAYS_DENIED };
    },
  };
}

function signature(fields: {
  refPayco: string;
  transactionId: string;
  amount: string;
  currency: string;
}): string {
  return createHash('sha256')
    .update(
      [
        CUSTOMER_ID,
        P_KEY,
        fields.refPayco,
        fields.transactionId,
        fields.amount,
        fields.currency,
      ].join('^'),
    )
    .digest('hex');
}

function confirmation(
  reference: string,
  overrides: Record<string, string> = {},
): Record<string, string> {
  const base: Record<string, string> = {
    x_ref_payco: `payco-${reference}`,
    x_id_invoice: reference,
    x_transaction_id: `tx-${reference}`,
    x_amount: '50000.00',
    x_currency_code: 'COP',
    x_response: 'Aceptada',
    x_test_request: 'true',
    ...overrides,
  };

  return {
    ...base,
    x_signature:
      overrides.x_signature ??
      signature({
        refPayco: base.x_ref_payco,
        transactionId: base.x_transaction_id,
        amount: base.x_amount,
        currency: base.x_currency_code,
      }),
  };
}

describe('Confirmación de pago de inscripción (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let server: () => Parameters<typeof request>[0];
  let establishmentId: string;
  let competitionId: string;

  beforeAll(async () => {
    const builder = Test.createTestingModule({ imports: [AppModule] });

    if (process.env.E2E_REAL_CERBOS !== '1') {
      builder.overrideProvider(AUTHORIZATION_SERVICE).useValue(deniedPdp());
    }

    const moduleRef = await builder.compile();
    app = moduleRef.createNestApplication();
    configureApp(app, app.get(AppConfigService), { swagger: false });
    await app.init();
    prisma = app.get(PrismaService);
    server = () => app.getHttpServer();

    const sport = await prisma.sport.findFirstOrThrow({
      where: { code: 'futbol' },
      select: { id: true },
    });
    const sello = `${Date.now()}`;
    const establishment = await prisma.establishment.create({
      data: {
        name: `E2E Inscripciones ${sello}`,
        slug: `e2e-inscripciones-${sello}`,
        timezone: 'America/Bogota',
        currency: 'COP',
        status: EstablishmentStatus.active,
      },
      select: { id: true },
    });
    establishmentId = establishment.id;

    const competition = await prisma.competition.create({
      data: {
        establishmentId,
        sportId: sport.id,
        name: `Copa Inscripciones ${sello}`,
        modality: CompetitionModality.individual,
        status: CompetitionStatus.published,
        visibility: CompetitionVisibility.public,
        registrationFeeMinor: SELLO,
        currency: 'COP',
      },
      select: { id: true },
    });
    competitionId = competition.id;
  });

  afterAll(async () => {
    if (prisma && establishmentId) {
      await prisma.competition.deleteMany({ where: { establishmentId } });
      await prisma.establishment.deleteMany({ where: { id: establishmentId } });
    }
    if (app) await app.close();
  });

  /** Inscripción pendiente de pago + cobro pendiente con referencia `evt_`. */
  async function pendingRegistration(): Promise<{
    registrationId: string;
    reference: string;
  }> {
    const registration = await prisma.registration.create({
      data: {
        competitionId,
        status: RegistrationStatus.pending_payment,
        amountMinor: SELLO,
        currency: 'COP',
      },
      select: { id: true },
    });
    const reference = `evt_${randomUUID()}`;
    await prisma.registrationPayment.create({
      data: {
        registrationId: registration.id,
        reference,
        providerSessionId: `session-${randomUUID()}`,
        amountMinor: SELLO,
        currency: 'COP',
      },
    });

    return { registrationId: registration.id, reference };
  }

  async function snapshot(registrationId: string) {
    const [registration, payment] = await Promise.all([
      prisma.registration.findUniqueOrThrow({
        where: { id: registrationId },
        select: {
          status: true,
          paymentMethod: true,
          paidAt: true,
          updatedAt: true,
        },
      }),
      prisma.registrationPayment.findFirstOrThrow({
        where: { registrationId },
        select: {
          status: true,
          providerRef: true,
          providerTransactionId: true,
        },
      }),
    ]);

    return { registration, payment };
  }

  it('rechaza una firma inválida sin tocar el cobro ni la inscripción', async () => {
    const { registrationId, reference } = await pendingRegistration();

    const response = await request(server())
      .post(WEBHOOK)
      .send(confirmation(reference, { x_signature: 'deadbeef' }))
      .expect(400);

    expect(response.body.code).toBe('INVALID_GATEWAY_SIGNATURE');

    const { registration, payment } = await snapshot(registrationId);
    expect(payment.status).toBe('pending');
    expect(payment.providerTransactionId).toBeNull();
    expect(registration.status).toBe(RegistrationStatus.pending_payment);
    expect(registration.paidAt).toBeNull();
  });

  it('rechaza una referencia de reserva: cada concepto cierra sus cobros', async () => {
    const { registrationId } = await pendingRegistration();

    const response = await request(server())
      .post(WEBHOOK)
      .send(confirmation(`cp_${randomUUID()}`))
      .expect(404);

    expect(response.body.code).toBe('REGISTRATION_PAYMENT_NOT_FOUND');

    const { registration } = await snapshot(registrationId);
    expect(registration.status).toBe(RegistrationStatus.pending_payment);
  });

  it('no encuentra una referencia de inscripción desconocida', async () => {
    const response = await request(server())
      .post(WEBHOOK)
      .send(confirmation(`evt_${randomUUID()}`))
      .expect(404);

    expect(response.body.code).toBe('REGISTRATION_PAYMENT_NOT_FOUND');
  });

  it('confirma la inscripción con la firma válida', async () => {
    const { registrationId, reference } = await pendingRegistration();

    const response = await request(server())
      .post(WEBHOOK)
      .send(confirmation(reference))
      .expect(200);

    expect(response.body).toMatchObject({
      reference,
      paymentStatus: 'paid',
      registrationStatus: 'confirmed',
      alreadyProcessed: false,
    });

    const { registration, payment } = await snapshot(registrationId);
    expect(payment.status).toBe('paid');
    expect(payment.providerRef).toBe(`payco-${reference}`);
    expect(payment.providerTransactionId).toBe(`tx-${reference}`);
    expect(registration.status).toBe(RegistrationStatus.confirmed);
    expect(registration.paymentMethod).toBe(PaymentMethod.card);
    expect(registration.paidAt).not.toBeNull();
  });

  it('reconoce el reintento del webhook sin volver a escribir', async () => {
    const { registrationId, reference } = await pendingRegistration();

    await request(server()).post(WEBHOOK).send(confirmation(reference)).expect(200);
    const first = await snapshot(registrationId);

    const retry = await request(server())
      .post(WEBHOOK)
      .send(confirmation(reference))
      .expect(200);

    expect(retry.body).toMatchObject({
      paymentStatus: 'paid',
      registrationStatus: 'confirmed',
      alreadyProcessed: true,
    });

    const second = await snapshot(registrationId);
    expect(second.registration.updatedAt).toEqual(first.registration.updatedAt);
    expect(second.registration.paidAt).toEqual(first.registration.paidAt);
    expect(second.payment.providerTransactionId).toBe(
      first.payment.providerTransactionId,
    );
  });

  it('serializa dos confirmaciones concurrentes de la misma transacción', async () => {
    const { registrationId, reference } = await pendingRegistration();

    const responses = await Promise.all([
      request(server()).post(WEBHOOK).send(confirmation(reference)),
      request(server()).post(WEBHOOK).send(confirmation(reference)),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.body.paymentStatus).toBe('paid');
      expect(response.body.registrationStatus).toBe('confirmed');
    }
    expect(
      responses.filter((response) => response.body.alreadyProcessed === false),
    ).toHaveLength(1);

    const { registration } = await snapshot(registrationId);
    expect(registration.status).toBe(RegistrationStatus.confirmed);
  });

  it('rechaza el mismo cobro confirmado por otra transacción', async () => {
    const { registrationId, reference } = await pendingRegistration();

    await request(server()).post(WEBHOOK).send(confirmation(reference)).expect(200);

    const conflict = await request(server())
      .post(WEBHOOK)
      .send(
        confirmation(reference, {
          x_transaction_id: `tx-otra-${reference}`,
          x_ref_payco: `payco-otra-${reference}`,
        }),
      )
      .expect(409);

    expect(conflict.body.code).toBe('REGISTRATION_REFERENCE_REUSED');

    const { registration } = await snapshot(registrationId);
    expect(registration.status).toBe(RegistrationStatus.confirmed);
  });

  it('guarda el rechazo del proveedor sin confirmar la inscripción', async () => {
    const { registrationId, reference } = await pendingRegistration();

    const response = await request(server())
      .post(WEBHOOK)
      .send(confirmation(reference, { x_response: 'Rechazada' }))
      .expect(200);

    expect(response.body.paymentStatus).toBe('declined');

    const { registration, payment } = await snapshot(registrationId);
    expect(payment.status).toBe('declined');
    expect(registration.status).toBe(RegistrationStatus.pending_payment);
    expect(registration.paidAt).toBeNull();
  });

  it('no confirma cuando el monto no concilia con la inscripción', async () => {
    const { registrationId, reference } = await pendingRegistration();

    const response = await request(server())
      .post(WEBHOOK)
      .send(confirmation(reference, { x_amount: '90000.00' }))
      .expect(200);

    expect(response.body.paymentStatus).toBe('pending');

    const { registration, payment } = await snapshot(registrationId);
    expect(payment.status).toBe('pending');
    expect(payment.providerTransactionId).toBe(`tx-${reference}`);
    expect(registration.status).toBe(RegistrationStatus.pending_payment);
    expect(registration.paidAt).toBeNull();
  });
});
