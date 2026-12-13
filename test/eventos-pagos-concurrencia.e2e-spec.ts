import { createHash, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  CompetitionModality,
  CompetitionStatus,
  CompetitionVisibility,
  EstablishmentStatus,
  GroupScope,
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
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '../src/modules/card-payments/gateway/payment-gateway.types';
import { EventCompetitionGroupsService } from '../src/modules/eventos/event-competition-groups.service';
import { EventRegistrationPaymentsService } from '../src/modules/eventos/event-registration-payments.service';
import { EventRegistrationsService } from '../src/modules/eventos/event-registrations.service';
import { buildE2eRegisterBody } from './e2e-register-body';

jest.setTimeout(120_000);

const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'frase-segura-2026';
const WEBHOOK = '/api/v1/webhooks/davipay/eventos';
const FEE = 50_000n;
const CUSTOMER_ID = 'test-customer-id';
const P_KEY = 'test-p-key';
/** Ancho de la ventana en la que dos peticiones se solapan de verdad. */
const GATEWAY_DELAY_MS = 50;

/** PDP inerte: las rutas públicas no pasan por Cerbos y aquí no hay guards. */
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

/** Aviso firmado de DaviPay; `x_response` y `x_id_invoice` no van en la firma. */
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

interface TestUser {
  userId: string;
  email: string;
  token: string;
}

describe('Concurrencia real de pagos e inscripciones (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let payments: EventRegistrationPaymentsService;
  let registrations: EventRegistrationsService;
  let groups: EventCompetitionGroupsService;

  let gateway: PaymentGateway;
  let originalCreateCheckoutSession: PaymentGateway['createCheckoutSession'];
  let gatewayCalls = 0;
  let ipCounter = 0;

  let admin: TestUser;
  let establishmentId: string;
  let sportId: string;

  const server = () => app.getHttpServer();

  function nextIp(): string {
    ipCounter += 1;
    return `10.94.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
  }

  async function registerUser(label: string): Promise<TestUser> {
    const ip = nextIp();
    const email = `e2e-concurrencia-${label}-${Date.now()}-${ipCounter}@example.com`;

    const registered = await request(server())
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', ip)
      .send(buildE2eRegisterBody(email, PASSWORD, label))
      .expect(201);

    const verificationToken = registered.body?.dev?.verificationToken as string;
    expect(typeof verificationToken).toBe('string');

    await request(server())
      .post('/api/v1/auth/verify-email')
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', ip)
      .send({ token: verificationToken })
      .expect(200);

    const login = await request(server())
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', nextIp())
      .send({ email, password: PASSWORD })
      .expect(200);

    return {
      userId: login.body.user.id as string,
      email,
      token: login.body.accessToken as string,
    };
  }

  async function registerAdmin(): Promise<TestUser> {
    const user = await registerUser('admin');
    const group = await prisma.securityGroup.findFirstOrThrow({
      where: { establishmentId: null, slug: 'platform-admin' },
      select: { id: true },
    });
    await prisma.userGlobalGroup.create({
      data: {
        userId: user.userId,
        groupId: group.id,
        groupScope: GroupScope.global,
      },
    });

    return user;
  }

  /** Competencia publicada y gratuita de crear: cada caso estrena la suya. */
  async function createCompetition(label: string): Promise<string> {
    const competition = await prisma.competition.create({
      data: {
        establishmentId,
        sportId,
        name: `Copa ${label} ${randomUUID().slice(0, 8)}`,
        modality: CompetitionModality.individual,
        status: CompetitionStatus.published,
        visibility: CompetitionVisibility.public,
        registrationFeeMinor: FEE,
        currency: 'COP',
      },
      select: { id: true },
    });

    return competition.id;
  }

  async function pendingRegistration(competitionId: string): Promise<string> {
    const registration = await prisma.registration.create({
      data: {
        competitionId,
        userId: admin.userId,
        status: RegistrationStatus.pending_payment,
        amountMinor: FEE,
        currency: 'COP',
      },
      select: { id: true },
    });

    return registration.id;
  }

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
    payments = app.get(EventRegistrationPaymentsService);
    registrations = app.get(EventRegistrationsService);
    groups = app.get(EventCompetitionGroupsService);

    // La pasarela del entorno de test es la determinista: se le añade un
    // contador y un retardo para que la segunda petición caiga mientras la
    // primera está abriendo el checkout. Firma y parseo siguen siendo reales.
    gateway = app.get<PaymentGateway>(PAYMENT_GATEWAY);
    originalCreateCheckoutSession =
      gateway.createCheckoutSession.bind(gateway);
    jest
      .spyOn(gateway, 'createCheckoutSession')
      .mockImplementation(async (input) => {
        gatewayCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, GATEWAY_DELAY_MS));
        return originalCreateCheckoutSession(input);
      });

    const sport = await prisma.sport.findFirstOrThrow({
      where: { code: 'futbol' },
      select: { id: true },
    });
    sportId = sport.id;

    admin = await registerAdmin();

    const sello = `${Date.now()}`;
    const establishment = await prisma.establishment.create({
      data: {
        name: `E2E Concurrencia ${sello}`,
        slug: `e2e-concurrencia-${sello}`,
        timezone: 'America/Bogota',
        currency: 'COP',
        status: EstablishmentStatus.active,
        planId: 'basic',
      },
      select: { id: true },
    });
    establishmentId = establishment.id;
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (prisma && establishmentId) {
      await prisma.competition.deleteMany({ where: { establishmentId } });
      await prisma.establishment.deleteMany({ where: { id: establishmentId } });
    }
    if (app) await app.close();
  });

  beforeEach(() => {
    gatewayCalls = 0;
  });

  it('dos startCard simultáneos abren un solo intento y una sola sesión', async () => {
    const competitionId = await createCompetition('cobro');
    const registrationId = await pendingRegistration(competitionId);

    const settled = await Promise.allSettled([
      payments.startCard(admin.userId, registrationId),
      payments.startCard(admin.userId, registrationId),
    ]);

    const fulfilled = settled.filter(
      (result) => result.status === 'fulfilled',
    ) as PromiseFulfilledResult<
      Awaited<ReturnType<EventRegistrationPaymentsService['startCard']>>
    >[];
    const rejected = settled.filter(
      (result) => result.status === 'rejected',
    ) as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0].reason as { code?: string }).code).toBe(
      'REGISTRATION_PAYMENT_IN_PROGRESS',
    );

    // Una fila (un intento, una referencia) y una única llamada a la pasarela.
    const rows = await prisma.registrationPayment.findMany({
      where: { registrationId },
      select: { reference: true, providerSessionId: true, status: true },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('pending');
    expect(rows[0].reference.startsWith('evt_')).toBe(true);
    expect(rows[0].providerSessionId).toBe(
      fulfilled[0].value.checkout.sessionId,
    );
    expect(gatewayCalls).toBe(1);

    // El reintento del que perdió reutiliza la sesión viva, sin otra llamada.
    const retry = await payments.startCard(admin.userId, registrationId);
    expect(retry.checkout.sessionId).toBe(fulfilled[0].value.checkout.sessionId);
    expect(gatewayCalls).toBe(1);
    expect(
      await prisma.registrationPayment.count({ where: { registrationId } }),
    ).toBe(1);
  });

  it('dos pagos manuales simultáneos no se pisan: uno cobra y el otro recibe 409', async () => {
    const competitionId = await createCompetition('manual');
    const registrationId = await pendingRegistration(competitionId);

    const settled = await Promise.allSettled([
      registrations.payManual(
        admin.userId,
        establishmentId,
        competitionId,
        registrationId,
        { method: PaymentMethod.cash },
      ),
      registrations.payManual(
        admin.userId,
        establishmentId,
        competitionId,
        registrationId,
        { method: PaymentMethod.transfer },
      ),
    ]);

    const fulfilled = settled.filter(
      (result) => result.status === 'fulfilled',
    ) as PromiseFulfilledResult<
      Awaited<ReturnType<EventRegistrationsService['payManual']>>
    >[];
    const rejected = settled.filter(
      (result) => result.status === 'rejected',
    ) as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0].reason as { code?: string }).code).toBe('ALREADY_PAID');

    // La fila conserva el método y la fecha del ganador, no los del perdedor.
    const row = await prisma.registration.findUniqueOrThrow({
      where: { id: registrationId },
      select: { status: true, paymentMethod: true, paidAt: true },
    });
    expect(row.status).toBe(RegistrationStatus.confirmed);
    expect(row.paymentMethod).toBe(fulfilled[0].value.paymentMethod);
    expect(row.paidAt).not.toBeNull();
  });

  it('el pago manual no sobrescribe una inscripción ya pagada con tarjeta', async () => {
    const competitionId = await createCompetition('tarjeta');
    const registrationId = await pendingRegistration(competitionId);

    const started = await payments.startCard(admin.userId, registrationId);
    await request(server())
      .post(WEBHOOK)
      .send(confirmation(started.reference))
      .expect(200);

    await expect(
      registrations.payManual(
        admin.userId,
        establishmentId,
        competitionId,
        registrationId,
        { method: PaymentMethod.cash },
      ),
    ).rejects.toMatchObject({ code: 'ALREADY_PAID', status: 409 });

    const row = await prisma.registration.findUniqueOrThrow({
      where: { id: registrationId },
      select: { status: true, paymentMethod: true },
    });
    expect(row.status).toBe(RegistrationStatus.confirmed);
    expect(row.paymentMethod).toBe(PaymentMethod.card);
  });

  it('cancelar y confirmar a la vez no revive una inscripción cancelada', async () => {
    const competitionId = await createCompetition('estado');
    const registrationId = await pendingRegistration(competitionId);
    await prisma.registration.update({
      where: { id: registrationId },
      data: { paidAt: new Date() },
    });

    const settled = await Promise.allSettled([
      registrations.updateStatus(
        admin.userId,
        establishmentId,
        competitionId,
        registrationId,
        RegistrationStatus.cancelled,
      ),
      registrations.updateStatus(
        admin.userId,
        establishmentId,
        competitionId,
        registrationId,
        RegistrationStatus.confirmed,
      ),
    ]);

    const fulfilled = settled.filter(
      (result) => result.status === 'fulfilled',
    ) as PromiseFulfilledResult<
      Awaited<ReturnType<EventRegistrationsService['updateStatus']>>
    >[];
    const rejected = settled.filter(
      (result) => result.status === 'rejected',
    ) as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0].reason as { code?: string }).code).toBe(
      'REGISTRATION_CHANGED',
    );

    const row = await prisma.registration.findUniqueOrThrow({
      where: { id: registrationId },
      select: { status: true },
    });
    // El estado final es el del ganador: nunca se resucita una cancelación.
    expect(row.status).toBe(fulfilled[0].value.status);
  });

  it('una asignación con una inscripción inexistente no mueve ningún equipo', async () => {
    const competitionId = await createCompetition('grupos');
    const group = await prisma.competitionGroup.create({
      data: { competitionId, name: 'Grupo A', phase: 'grupos' },
      select: { id: true },
    });
    const team = await prisma.team.create({
      data: {
        competitionId,
        name: `Equipo ${randomUUID().slice(0, 8)}`,
        leaderId: admin.userId,
      },
      select: { id: true },
    });

    await expect(
      groups.assignGroup(
        admin.userId,
        establishmentId,
        competitionId,
        group.id,
        { teamIds: [team.id], registrationIds: [randomUUID()] },
      ),
    ).rejects.toMatchObject({ code: 'REGISTRATION_NOT_FOUND', status: 404 });

    const after = await prisma.team.findUniqueOrThrow({
      where: { id: team.id },
      select: { groupId: true },
    });
    expect(after.groupId).toBeNull();
  });

  it('procesa el aviso Pendiente y luego la Aceptada de la misma transacción', async () => {
    const competitionId = await createCompetition('webhook');
    const registrationId = await pendingRegistration(competitionId);
    const reference = `evt_${randomUUID()}`;
    await prisma.registrationPayment.create({
      data: {
        registrationId,
        reference,
        providerSessionId: `session-${randomUUID()}`,
        amountMinor: FEE,
        currency: 'COP',
      },
    });

    const pending = await request(server())
      .post(WEBHOOK)
      .send(confirmation(reference, { x_response: 'Pendiente' }))
      .expect(200);
    expect(pending.body).toMatchObject({
      reference,
      paymentStatus: 'pending',
      registrationStatus: 'pending_payment',
      alreadyProcessed: false,
    });

    // La misma transacción ahora aprobada: no es un replay, cierra el cobro.
    const approved = await request(server())
      .post(WEBHOOK)
      .send(confirmation(reference))
      .expect(200);
    expect(approved.body).toMatchObject({
      reference,
      paymentStatus: 'paid',
      registrationStatus: 'confirmed',
      alreadyProcessed: false,
    });

    const registration = await prisma.registration.findUniqueOrThrow({
      where: { id: registrationId },
      select: { status: true, paymentMethod: true, paidAt: true },
    });
    expect(registration.status).toBe(RegistrationStatus.confirmed);
    expect(registration.paymentMethod).toBe(PaymentMethod.card);
    expect(registration.paidAt).not.toBeNull();

    // El reintento posterior sí es idempotente.
    const retry = await request(server())
      .post(WEBHOOK)
      .send(confirmation(reference))
      .expect(200);
    expect(retry.body).toMatchObject({ paymentStatus: 'paid', alreadyProcessed: true });
  });

  it('una transacción distinta sobre un cobro pendiente queda para conciliación', async () => {
    const competitionId = await createCompetition('mismatch');
    const registrationId = await pendingRegistration(competitionId);
    const reference = `evt_${randomUUID()}`;
    await prisma.registrationPayment.create({
      data: {
        registrationId,
        reference,
        providerSessionId: `session-${randomUUID()}`,
        amountMinor: FEE,
        currency: 'COP',
      },
    });

    await request(server())
      .post(WEBHOOK)
      .send(confirmation(reference, { x_response: 'Pendiente' }))
      .expect(200);

    const conflict = await request(server())
      .post(WEBHOOK)
      .send(
        confirmation(reference, {
          x_transaction_id: `tx-otra-${reference}`,
          x_ref_payco: `payco-otra-${reference}`,
        }),
      )
      .expect(409);
    expect(conflict.body.code).toBe('REGISTRATION_TRANSACTION_MISMATCH');

    const registration = await prisma.registration.findUniqueOrThrow({
      where: { id: registrationId },
      select: { status: true, paidAt: true },
    });
    expect(registration.status).toBe(RegistrationStatus.pending_payment);
    expect(registration.paidAt).toBeNull();
  });
});
