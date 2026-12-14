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
import { AppLogger } from '../src/common/logging/app-logger.service';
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

  it('dos asignaciones simultáneas del mismo participante a grupos de la fase: una sola gana', async () => {
    // Sin el bloqueo las dos transacciones leen `group_id` en nulo, validan y
    // escriben: el participante termina en el último grupo que confirma y las
    // dos peticiones responden éxito.
    const competitionId = await createCompetition('dos-grupos');
    const groupA = await prisma.competitionGroup.create({
      data: { competitionId, name: 'Grupo A', phase: 'grupos' },
      select: { id: true },
    });
    const groupB = await prisma.competitionGroup.create({
      data: { competitionId, name: 'Grupo B', phase: 'grupos' },
      select: { id: true },
    });
    const registrationId = await pendingRegistration(competitionId);

    const settled = await Promise.allSettled([
      groups.assignGroup(admin.userId, establishmentId, competitionId, groupA.id, {
        registrationIds: [registrationId],
      }),
      groups.assignGroup(admin.userId, establishmentId, competitionId, groupB.id, {
        registrationIds: [registrationId],
      }),
    ]);

    const fulfilled = settled.filter(
      (result) => result.status === 'fulfilled',
    ) as PromiseFulfilledResult<{ participants: unknown[] }>[];
    const rejected = settled.filter(
      (result) => result.status === 'rejected',
    ) as PromiseRejectedResult[];

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0].reason as { code?: string }).code).toBe(
      'REGISTRATION_ALREADY_IN_PHASE',
    );

    // El ganador se lleva al participante y lo devuelve ya dentro del grupo.
    const winner = settled[0].status === 'fulfilled' ? groupA : groupB;
    expect(fulfilled[0].value.participants).toHaveLength(1);

    const row = await prisma.registration.findUniqueOrThrow({
      where: { id: registrationId },
      select: { groupId: true },
    });
    expect(row.groupId).toBe(winner.id);
  });

  it('no borra un grupo que recibe participantes entre el conteo y el borrado', async () => {
    // Sin el bloqueo, el conteo ve el grupo vacío y el `DELETE` corre después
    // de que la asignación escriba: el FK es `ON DELETE SET NULL` y la
    // pertenencia recién creada se pierde en silencio.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const competitionId = await createCompetition(`borrado-${attempt}`);
      const group = await prisma.competitionGroup.create({
        data: { competitionId, name: 'Grupo X', phase: 'grupos' },
        select: { id: true },
      });
      const registrationId = await pendingRegistration(competitionId);

      const [assigned, deleted] = await Promise.allSettled([
        groups.assignGroup(
          admin.userId,
          establishmentId,
          competitionId,
          group.id,
          { registrationIds: [registrationId] },
        ),
        groups.deleteGroup(
          admin.userId,
          establishmentId,
          competitionId,
          group.id,
        ),
      ]);

      const row = await prisma.registration.findUniqueOrThrow({
        where: { id: registrationId },
        select: { groupId: true },
      });
      const exists = await prisma.competitionGroup.findUnique({
        where: { id: group.id },
        select: { id: true },
      });

      if (assigned.status === 'fulfilled') {
        // Ganó la asignación: el grupo sigue vivo y el participante dentro.
        expect(exists).not.toBeNull();
        expect(row.groupId).toBe(group.id);
        expect(deleted.status).toBe('rejected');
        expect((deleted as PromiseRejectedResult).reason).toMatchObject({
          code: 'GROUP_NOT_EMPTY',
        });
      } else {
        // Ganó el borrado: la asignación recibió 404 y no quedó pertenencia
        // apuntando a un grupo inexistente.
        expect((assigned as PromiseRejectedResult).reason).toMatchObject({
          code: 'GROUP_NOT_FOUND',
        });
        expect(exists).toBeNull();
        expect(row.groupId).toBeNull();
        expect(deleted.status).toBe('fulfilled');
      }
    }
  });

  it('un aviso aprobado tardío sobre una inscripción pagada a mano no concilia y avisa una sola vez', async () => {
    const competitionId = await createCompetition('tardio');
    const registrationId = await pendingRegistration(competitionId);
    const started = await payments.startCard(admin.userId, registrationId);

    await registrations.payManual(
      admin.userId,
      establishmentId,
      competitionId,
      registrationId,
      { method: PaymentMethod.cash },
    );
    const before = await prisma.registration.findUniqueOrThrow({
      where: { id: registrationId },
      select: { status: true, paymentMethod: true, paidAt: true, amountMinor: true },
    });

    const logger = app.get(AppLogger);
    const warn = jest.spyOn(logger.raw, 'warn');

    const first = await request(server())
      .post(WEBHOOK)
      .send(confirmation(started.reference))
      .expect(200);
    expect(first.body).toMatchObject({
      reference: started.reference,
      paymentStatus: 'paid_unmatched',
      registrationStatus: 'confirmed',
      alreadyProcessed: false,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatchObject({
      event: 'registration_payment_unmatched',
      registrationPaymentMethod: PaymentMethod.cash,
      registrationPaidAt: before.paidAt?.toISOString(),
    });

    // El reintento del proveedor no vuelve a avisar ni reescribe el cobro.
    const retry = await request(server())
      .post(WEBHOOK)
      .send(confirmation(started.reference))
      .expect(200);
    expect(retry.body).toMatchObject({
      paymentStatus: 'paid_unmatched',
      alreadyProcessed: true,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();

    // La inscripción conserva método, importe y fecha del pago manual.
    const after = await prisma.registration.findUniqueOrThrow({
      where: { id: registrationId },
      select: { status: true, paymentMethod: true, paidAt: true, amountMinor: true },
    });
    expect(after).toEqual(before);

    // El cobro guarda la traza de la transacción y queda marcado para revisión.
    const paymentRow = await prisma.registrationPayment.findUniqueOrThrow({
      where: { reference: started.reference },
      select: {
        status: true,
        providerRef: true,
        providerTransactionId: true,
      },
    });
    expect(paymentRow.status).toBe('paid_unmatched');
    expect(paymentRow.providerRef).toBe(`payco-${started.reference}`);
    expect(paymentRow.providerTransactionId).toBe(`tx-${started.reference}`);
  });
});
