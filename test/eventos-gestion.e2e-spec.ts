import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import {
  CompetitionModality,
  CompetitionStatus,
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
  type QueryPlan,
} from '../src/common/authz/authorization.types';
import { PrismaService } from '../src/prisma/prisma.service';
import { EventCompetitionGroupsService } from '../src/modules/eventos/event-competition-groups.service';
import { EventMatchesService } from '../src/modules/eventos/event-matches.service';
import { EventRegistrationsService } from '../src/modules/eventos/event-registrations.service';
import { withE2eEstablishmentOnboarding } from './e2e-establishment-body';
import { buildE2eRegisterBody } from './e2e-register-body';

jest.setTimeout(120_000);

const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'frase-segura-2026';
const TIMEZONE = 'America/Bogota';

/**
 * PDP de doble en proceso: decide con los permisos que el resolver ya sacó de
 * la base, sin Cerbos. Lo que se prueba aquí es la comprobación del servicio
 * (permiso de grupo + capacidad del plan), no la política.
 */
function dbScopedPdp(): AuthorizationService {
  return {
    async can(principal, resourceKind, action, resource): Promise<boolean> {
      const scope = principal.permissions[`${resourceKind}:${action}`];
      if (!scope) return false;
      if (scope === 'platform') return true;
      if (scope === 'establishment') {
        return (
          typeof principal.establishmentId === 'string' &&
          resource?.establishmentId === principal.establishmentId
        );
      }

      return false;
    },
    async plan(principal, resourceKind, action): Promise<QueryPlan> {
      const scope = principal.permissions[`${resourceKind}:${action}`];
      if (!scope) return { kind: PLAN_KIND.ALWAYS_DENIED };
      if (scope === 'platform') return { kind: PLAN_KIND.ALWAYS_ALLOWED };

      return { kind: PLAN_KIND.ALWAYS_ALLOWED };
    },
  };
}

interface TestUser {
  userId: string;
  email: string;
  token: string;
}

describe('Gestión de torneos por sede (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let competitionGroups: EventCompetitionGroupsService;
  let registrations: EventRegistrationsService;
  let matches: EventMatchesService;
  let ipCounter = 0;

  let admin: TestUser;
  let ownerFree: TestUser;
  let ownerPaid: TestUser;
  let player: TestUser;

  let freeEstablishmentId: string;
  let paidEstablishmentId: string;
  let freeCompetitionId: string;
  let paidCompetitionId: string;

  const server = () => app.getHttpServer();

  function nextIp(): string {
    ipCounter += 1;
    return `10.93.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
  }

  async function registerUser(label: string): Promise<TestUser> {
    const ip = nextIp();
    const email = `e2e-gestion-${label}-${Date.now()}-${ipCounter}@example.com`;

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

    return login(email);
  }

  async function login(email: string): Promise<TestUser> {
    const response = await request(server())
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', nextIp())
      .send({ email, password: PASSWORD })
      .expect(200);

    return {
      userId: response.body.user.id as string,
      email,
      token: response.body.accessToken as string,
    };
  }

  async function registerAdmin(): Promise<TestUser> {
    const user = await registerUser('admin');
    const group = await prisma.securityGroup.findFirstOrThrow({
      where: { establishmentId: null, slug: 'platform-admin' },
      select: { id: true },
    });
    await prisma.userGlobalGroup.create({
      data: { userId: user.userId, groupId: group.id, groupScope: GroupScope.global },
    });

    return login(user.email);
  }

  async function createEstablishment(
    name: string,
    slug: string,
    ownerUserId: string,
    planId: string,
  ): Promise<string> {
    const response = await request(server())
      .post('/api/v1/admin/establishments')
      .set('Authorization', `Bearer ${admin.token}`)
      .set('Origin', ORIGIN)
      .send(
        withE2eEstablishmentOnboarding({
          name,
          slug,
          timezone: TIMEZONE,
          currency: 'COP',
          transferKey: 'llave-transferencia-gestion-e2e',
          ownerUserId,
        }),
      )
      .expect(201);

    const establishmentId = response.body.id as string;
    if (planId !== 'free') {
      await prisma.establishment.update({
        where: { id: establishmentId },
        data: { planId },
      });
    }

    return establishmentId;
  }

  async function createCompetition(
    establishmentId: string,
    name: string,
  ): Promise<string> {
    const sport = await prisma.sport.findFirstOrThrow({
      where: { code: 'futbol' },
      select: { id: true },
    });
    const competition = await prisma.competition.create({
      data: {
        establishmentId,
        sportId: sport.id,
        name,
        modality: CompetitionModality.individual,
        status: CompetitionStatus.published,
        registrationFeeMinor: 50_000n,
        currency: 'COP',
      },
      select: { id: true },
    });

    return competition.id;
  }

  beforeAll(async () => {
    const builder = Test.createTestingModule({ imports: [AppModule] });
    if (process.env.E2E_REAL_CERBOS !== '1') {
      builder.overrideProvider(AUTHORIZATION_SERVICE).useValue(dbScopedPdp());
    }

    const moduleRef = await builder.compile();
    app = moduleRef.createNestApplication();
    configureApp(app, app.get(AppConfigService), { swagger: false });
    await app.init();
    prisma = app.get(PrismaService);
    competitionGroups = app.get(EventCompetitionGroupsService);
    registrations = app.get(EventRegistrationsService);
    matches = app.get(EventMatchesService);

    admin = await registerAdmin();
    ownerFree = await registerUser('owner-free');
    ownerPaid = await registerUser('owner-paid');
    player = await registerUser('player');

    const sello = `${Date.now()}`;
    freeEstablishmentId = await createEstablishment(
      'E2E Gestión Free',
      `e2e-gestion-free-${sello}`,
      ownerFree.userId,
      'free',
    );
    paidEstablishmentId = await createEstablishment(
      'E2E Gestión Pagada',
      `e2e-gestion-paid-${sello}`,
      ownerPaid.userId,
      'basic',
    );
    freeCompetitionId = await createCompetition(
      freeEstablishmentId,
      `Copa Free ${sello}`,
    );
    paidCompetitionId = await createCompetition(
      paidEstablishmentId,
      `Copa Pagada ${sello}`,
    );
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.competition.deleteMany({
        where: { establishmentId: { in: [freeEstablishmentId, paidEstablishmentId] } },
      });
      await prisma.establishment.deleteMany({
        where: { id: { in: [freeEstablishmentId, paidEstablishmentId] } },
      });
    }
    if (app) await app.close();
  });

  it('una sede Free no puede crear grupos y no escribe nada', async () => {
    const before = await prisma.competitionGroup.count({
      where: { competitionId: freeCompetitionId },
    });

    await expect(
      competitionGroups.createGroup(ownerFree.userId, freeEstablishmentId, freeCompetitionId, {
        name: 'Grupo A',
      }),
    ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED', status: 403 });

    const after = await prisma.competitionGroup.count({
      where: { competitionId: freeCompetitionId },
    });
    expect(after).toBe(before);
  });

  it('una sede con el plan contratado gestiona los grupos', async () => {
    const group = await competitionGroups.createGroup(
      ownerPaid.userId,
      paidEstablishmentId,
      paidCompetitionId,
      { name: 'Grupo A' },
    );

    expect(group.name).toBe('Grupo A');
    const groups = await competitionGroups.listGroups(
      ownerPaid.userId,
      paidEstablishmentId,
      paidCompetitionId,
    );
    expect(groups).toHaveLength(1);
  });

  it('un jugador sin gestión de la sede recibe 403 y no escribe', async () => {
    await expect(
      competitionGroups.createGroup(player.userId, paidEstablishmentId, paidCompetitionId, {
        name: 'Grupo intruso',
      }),
    ).rejects.toMatchObject({ code: 'VENUE_FORBIDDEN', status: 403 });

    const groups = await prisma.competitionGroup.count({
      where: { competitionId: paidCompetitionId, name: 'Grupo intruso' },
    });
    expect(groups).toBe(0);
  });

  it('el estado de inscripción exige gestión aunque el plan esté contratado', async () => {
    const registration = await prisma.registration.create({
      data: {
        competitionId: paidCompetitionId,
        status: RegistrationStatus.pending_payment,
        amountMinor: 50_000n,
        currency: 'COP',
      },
      select: { id: true },
    });

    await expect(
      registrations.updateStatus(
        player.userId,
        paidEstablishmentId,
        paidCompetitionId,
        registration.id,
        RegistrationStatus.confirmed,
      ),
    ).rejects.toMatchObject({ code: 'VENUE_FORBIDDEN', status: 403 });

    const stored = await prisma.registration.findUniqueOrThrow({
      where: { id: registration.id },
      select: { status: true },
    });
    expect(stored.status).toBe(RegistrationStatus.pending_payment);
  });

  it('el pago manual exige gestión y funciona con el plan contratado', async () => {
    const registration = await prisma.registration.create({
      data: {
        competitionId: paidCompetitionId,
        status: RegistrationStatus.pending_payment,
        amountMinor: 50_000n,
        currency: 'COP',
      },
      select: { id: true },
    });

    await expect(
      registrations.payManual(
        player.userId,
        paidEstablishmentId,
        paidCompetitionId,
        registration.id,
        { method: PaymentMethod.cash },
      ),
    ).rejects.toMatchObject({ code: 'VENUE_FORBIDDEN', status: 403 });

    const paid = await registrations.payManual(
      ownerPaid.userId,
      paidEstablishmentId,
      paidCompetitionId,
      registration.id,
      { method: PaymentMethod.cash },
    );
    expect(paid.status).toBe(RegistrationStatus.confirmed);

    const stored = await prisma.registration.findUniqueOrThrow({
      where: { id: registration.id },
      select: { status: true, paymentMethod: true },
    });
    expect(stored).toMatchObject({
      status: RegistrationStatus.confirmed,
      paymentMethod: PaymentMethod.cash,
    });
  });

  it('crear un partido exige gestión y no deja partidos a medias', async () => {
    const home = await prisma.registration.create({
      data: {
        competitionId: paidCompetitionId,
        userId: player.userId,
        status: RegistrationStatus.confirmed,
        amountMinor: 50_000n,
        currency: 'COP',
      },
      select: { id: true },
    });
    const away = await prisma.registration.create({
      data: {
        competitionId: paidCompetitionId,
        userId: ownerFree.userId,
        status: RegistrationStatus.confirmed,
        amountMinor: 50_000n,
        currency: 'COP',
      },
      select: { id: true },
    });

    await expect(
      matches.create(player.userId, paidEstablishmentId, paidCompetitionId, {
        homeRegistrationId: home.id,
        awayRegistrationId: away.id,
      }),
    ).rejects.toMatchObject({ code: 'VENUE_FORBIDDEN', status: 403 });

    const count = await prisma.match.count({
      where: { competitionId: paidCompetitionId },
    });
    expect(count).toBe(0);

    const created = await matches.create(
      ownerPaid.userId,
      paidEstablishmentId,
      paidCompetitionId,
      { homeRegistrationId: home.id, awayRegistrationId: away.id },
    );
    expect(created.competitionId).toBe(paidCompetitionId);
  });

  it('por HTTP: la sede Free responde 403 al crear un grupo y no lo crea', async () => {
    const response = await request(server())
      .post(
        `/api/v1/establishments/${freeEstablishmentId}/eventos/competencias/${freeCompetitionId}/grupos`,
      )
      .set('Authorization', `Bearer ${ownerFree.token}`)
      .set('Origin', ORIGIN)
      .send({ name: 'Grupo HTTP free' })
      .expect(403);

    expect(response.body.code).toBe('CAPABILITY_DENIED');
    expect(
      await prisma.competitionGroup.count({
        where: { competitionId: freeCompetitionId },
      }),
    ).toBe(0);
  });

  it('por HTTP: la sede con el plan contratado crea el grupo', async () => {
    const response = await request(server())
      .post(
        `/api/v1/establishments/${paidEstablishmentId}/eventos/competencias/${paidCompetitionId}/grupos`,
      )
      .set('Authorization', `Bearer ${ownerPaid.token}`)
      .set('Origin', ORIGIN)
      .send({ name: 'Grupo HTTP pagado' })
      .expect(201);

    expect(response.body.name).toBe('Grupo HTTP pagado');
  });

  it('por HTTP: edita la ventana de la competencia y rechaza un fin anterior al inicio', async () => {
    const patchCompetition = (body: Record<string, unknown>) =>
      request(server())
        .patch(
          `/api/v1/establishments/${paidEstablishmentId}/eventos/competencias/${paidCompetitionId}`,
        )
        .set('Authorization', `Bearer ${ownerPaid.token}`)
        .set('Origin', ORIGIN)
        .send(body);

    // El PATCH valida las fechas contra la competencia releída bajo el candado.
    const updated = await patchCompetition({
      startsAt: '2027-05-01T10:00:00.000Z',
      endsAt: '2027-05-10T10:00:00.000Z',
    }).expect(200);

    expect(updated.body.startsAt).toBe('2027-05-01T10:00:00.000Z');
    expect(updated.body.endsAt).toBe('2027-05-10T10:00:00.000Z');

    await patchCompetition({ startsAt: '2027-05-20T10:00:00.000Z' }).expect(400);

    const stored = await prisma.competition.findUniqueOrThrow({
      where: { id: paidCompetitionId },
      select: { startsAt: true },
    });
    expect(stored.startsAt?.toISOString()).toBe('2027-05-01T10:00:00.000Z');
  });

  it('por HTTP: un jugador sin eventos:manage recibe 403 antes del servicio', async () => {
    const response = await request(server())
      .patch(
        `/api/v1/establishments/${paidEstablishmentId}/eventos/competencias/${paidCompetitionId}/grupos/${randomUUID()}`,
      )
      .set('Authorization', `Bearer ${player.token}`)
      .set('Origin', ORIGIN)
      .send({ name: 'Grupo ajeno' })
      .expect(403);

    expect(['TENANT_FORBIDDEN', 'PERMISSION_DENIED', 'EVENTOS_FORBIDDEN']).toContain(
      response.body.code as string,
    );
  });
});
