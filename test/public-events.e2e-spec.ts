import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import {
  CompetitionModality,
  CompetitionStatus,
  CompetitionVisibility,
  EstablishmentStatus,
  GroupScope,
} from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { AppConfigService } from '../src/config/app-config.service';
import { AUTHORIZATION_SERVICE } from '../src/common/authz/authorization.types';
import { PrismaService } from '../src/prisma/prisma.service';
import { withE2eEstablishmentOnboarding } from './e2e-establishment-body';
import { buildE2eAuthzService } from './e2e-authz-double';
import { buildE2eRegisterBody } from './e2e-register-body';

jest.setTimeout(120_000);

const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'frase-segura-2026'; // NOSONAR
const TIMEZONE = 'America/Bogota';
const PATH = '/api/v1/public/events';

/** Claves exactas del contrato público (m3ah); el cliente las consume tal cual. */
const EVENT_KEYS = [
  'endsAt',
  'establishment',
  'id',
  'name',
  'registrationOpen',
  'remainingSlots',
  'sport',
  'startsAt',
];
const ESTABLISHMENT_KEYS = ['city', 'id', 'name', 'slug'];

const SECRET_RULES = 'regla-secreta-e2e';
const SECRET_PRIZE = 'premio-secreto-e2e';
const SECRET_FEE = '424242';

interface TestUser {
  userId: string;
  email: string;
  token: string;
}

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * Vitrina pública de eventos (m3ah) contra PostgreSQL real y PDP Cerbos real
 * (`E2E_REAL_CERBOS=1`): catálogo anónimo de solo lectura, 404 uniforme para
 * todo lo que no es visible y rutas de inscripción todavía privadas.
 */
describe('Catálogo público de eventos (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let ipCounter = 0;

  let admin: TestUser;
  let ownerPaid: TestUser;
  let ownerFree: TestUser;
  let player: TestUser;

  let paidEstablishmentId: string;
  let secondEstablishmentId: string;
  let freeEstablishmentId: string;
  let suspendedEstablishmentId: string;

  let openEventId: string;
  let closedEventId: string;
  let noDateEventId: string;
  let padelEventId: string;
  let privateEventId: string;
  let draftEventId: string;
  let freePlanEventId: string;
  let suspendedEventId: string;

  let suffix: string;
  const createdEstablishments: string[] = [];

  const server = () => app.getHttpServer();

  function nextIp(): string {
    ipCounter += 1;
    return `10.94.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
  }

  async function registerUser(label: string): Promise<TestUser> {
    const ip = nextIp();
    const email = `e2e-vitrina-${label}-${Date.now()}-${ipCounter}@example.com`;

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
      data: {
        userId: user.userId,
        groupId: group.id,
        groupScope: GroupScope.global,
      },
    });

    return login(user.email);
  }

  async function createEstablishment(
    name: string,
    slug: string,
    city: string,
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
          city,
          timezone: TIMEZONE,
          currency: 'COP',
          transferKey: `llave-vitrina-${slug}`,
          ownerUserId,
        }),
      )
      .expect(201);

    const establishmentId = response.body.id as string;
    createdEstablishments.push(establishmentId);
    if (planId !== 'free') {
      await prisma.establishment.update({
        where: { id: establishmentId },
        data: { planId },
      });
    }

    return establishmentId;
  }

  async function createCompetition(input: {
    establishmentId: string;
    sportCode: string;
    name: string;
    status?: CompetitionStatus;
    visibility?: CompetitionVisibility;
    startsAt?: Date | null;
    registrationClosesAt?: Date | null;
    rules?: string | null;
    prize?: string | null;
    registrationFeeMinor?: bigint;
  }): Promise<string> {
    const sport = await prisma.sport.findFirstOrThrow({
      where: { code: input.sportCode },
      select: { id: true },
    });
    const competition = await prisma.competition.create({
      data: {
        establishmentId: input.establishmentId,
        sportId: sport.id,
        name: input.name,
        modality: CompetitionModality.individual,
        status: input.status ?? CompetitionStatus.published,
        visibility: input.visibility ?? CompetitionVisibility.public,
        startsAt: input.startsAt ?? null,
        registrationClosesAt: input.registrationClosesAt ?? null,
        rules: input.rules ?? null,
        prize: input.prize ?? null,
        registrationFeeMinor: input.registrationFeeMinor ?? 0n,
        currency: 'COP',
      },
      select: { id: true },
    });

    return competition.id;
  }

  function list(query: Record<string, string | number> = {}) {
    return request(server()).get(PATH).query(query).set('Origin', ORIGIN);
  }

  beforeAll(async () => {
    const builder = Test.createTestingModule({ imports: [AppModule] });
    if (process.env.E2E_REAL_CERBOS !== '1') {
      // Modo por defecto de `npm run test:e2e`: mismo doble de PDP que el
      // resto de suites. Con `E2E_REAL_CERBOS=1` decide el Cerbos real.
      builder
        .overrideProvider(AUTHORIZATION_SERVICE)
        .useValue(buildE2eAuthzService());
    }

    const moduleRef = await builder.compile();
    app = moduleRef.createNestApplication();
    configureApp(app, app.get(AppConfigService), { swagger: false });
    await app.init();
    prisma = app.get(PrismaService);

    admin = await registerAdmin();
    ownerPaid = await registerUser('owner-paid');
    ownerFree = await registerUser('owner-free');
    player = await registerUser('player');

    suffix = `${Date.now()}`;
    paidEstablishmentId = await createEstablishment(
      'E2E Vitrina Bogotá',
      `e2e-vitrina-bogota-${suffix}`,
      'Bogotá E2E',
      ownerPaid.userId,
      'basic',
    );
    secondEstablishmentId = await createEstablishment(
      'E2E Vitrina Medellín',
      `e2e-vitrina-medellin-${suffix}`,
      'Medellín E2E',
      ownerPaid.userId,
      'basic',
    );
    freeEstablishmentId = await createEstablishment(
      'E2E Vitrina Free',
      `e2e-vitrina-free-${suffix}`,
      'Cartagena E2E',
      ownerFree.userId,
      'free',
    );
    suspendedEstablishmentId = await createEstablishment(
      'E2E Vitrina Suspendida',
      `e2e-vitrina-suspendida-${suffix}`,
      'Santa Marta E2E',
      ownerPaid.userId,
      'basic',
    );
    await prisma.establishment.update({
      where: { id: suspendedEstablishmentId },
      data: { status: EstablishmentStatus.suspended },
    });

    openEventId = await createCompetition({
      establishmentId: paidEstablishmentId,
      sportCode: 'futbol',
      name: `Copa Abierta ${suffix}`,
      startsAt: new Date(isoIn(10)),
      registrationClosesAt: new Date(isoIn(5)),
      rules: SECRET_RULES,
      prize: SECRET_PRIZE,
      registrationFeeMinor: BigInt(SECRET_FEE),
    });
    closedEventId = await createCompetition({
      establishmentId: paidEstablishmentId,
      sportCode: 'futbol',
      name: `Copa Cerrada ${suffix}`,
      startsAt: new Date(isoIn(12)),
      registrationClosesAt: new Date(isoIn(-1)),
    });
    noDateEventId = await createCompetition({
      establishmentId: paidEstablishmentId,
      sportCode: 'futbol',
      name: `Copa Sin Fecha ${suffix}`,
      startsAt: null,
    });
    padelEventId = await createCompetition({
      establishmentId: secondEstablishmentId,
      sportCode: 'padel',
      name: `Copa Pádel ${suffix}`,
      startsAt: new Date(isoIn(11)),
    });
    privateEventId = await createCompetition({
      establishmentId: paidEstablishmentId,
      sportCode: 'futbol',
      name: `Copa Privada ${suffix}`,
      visibility: CompetitionVisibility.private,
      rules: SECRET_RULES,
    });
    draftEventId = await createCompetition({
      establishmentId: paidEstablishmentId,
      sportCode: 'futbol',
      name: `Copa Borrador ${suffix}`,
      status: CompetitionStatus.draft,
    });
    freePlanEventId = await createCompetition({
      establishmentId: freeEstablishmentId,
      sportCode: 'futbol',
      name: `Copa Plan Free ${suffix}`,
    });
    suspendedEventId = await createCompetition({
      establishmentId: suspendedEstablishmentId,
      sportCode: 'futbol',
      name: `Copa Sede Suspendida ${suffix}`,
    });
  });

  afterAll(async () => {
    if (prisma && createdEstablishments.length > 0) {
      await prisma.competition.deleteMany({
        where: { establishmentId: { in: createdEstablishments } },
      });
      await prisma.establishment.deleteMany({
        where: { id: { in: createdEstablishments } },
      });
    }
    if (app) await app.close();
  });

  it('responde 200 sin token y publica solo la forma de tarjeta', async () => {
    const response = await list({ pageSize: 48 }).expect(200);

    expect(Object.keys(response.body).sort()).toEqual([
      'items',
      'page',
      'pageSize',
      'total',
      'totalPages',
    ]);
    expect(response.body.page).toBe(1);
    expect(response.body.pageSize).toBe(48);

    const ids = response.body.items.map((item: { id: string }) => item.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        openEventId,
        closedEventId,
        noDateEventId,
        padelEventId,
      ]),
    );
    for (const hidden of [
      privateEventId,
      draftEventId,
      freePlanEventId,
      suspendedEventId,
    ]) {
      expect(ids).not.toContain(hidden);
    }

    for (const item of response.body.items) {
      expect(Object.keys(item).sort()).toEqual(EVENT_KEYS);
      expect(Object.keys(item.establishment).sort()).toEqual(
        ESTABLISHMENT_KEYS,
      );
      expect(item.remainingSlots).toBeNull();
      expect(typeof item.registrationOpen).toBe('boolean');
    }

    const open = response.body.items.find(
      (item: { id: string }) => item.id === openEventId,
    );
    expect(open).toMatchObject({
      name: `Copa Abierta ${suffix}`,
      sport: 'Fútbol',
      establishment: { id: paidEstablishmentId, city: 'Bogotá E2E' },
      registrationOpen: true,
    });
    expect(open.startsAt).not.toBeNull();
    expect(new Date(open.startsAt as string).toISOString()).toBe(
      open.startsAt,
    );

    const closed = response.body.items.find(
      (item: { id: string }) => item.id === closedEventId,
    );
    expect(closed.registrationOpen).toBe(false);
  });

  it('no filtra costos, reglas, premios ni contacto de la sede', async () => {
    const response = await list({ city: 'Bogotá E2E', pageSize: 48 }).expect(
      200,
    );
    const body = JSON.stringify(response.body);

    for (const marker of [
      SECRET_RULES,
      SECRET_PRIZE,
      SECRET_FEE,
      '"registrationFeeMinor"',
      '"rules"',
      '"prize"',
      '"tiebreakCriteria"',
      '"contactEmail"',
      '"contactPhone"',
      '"address"',
      '"planId"',
      '"transferKey"',
      '"currency"',
    ]) {
      expect(body).not.toContain(marker);
    }

    const open = response.body.items.find(
      (item: { id: string }) => item.id === openEventId,
    );
    expect(open.establishment).toEqual({
      id: paidEstablishmentId,
      name: 'E2E Vitrina Bogotá',
      slug: `e2e-vitrina-bogota-${suffix}`,
      city: 'Bogotá E2E',
    });
  });

  it('filtra por ciudad y deporte de forma tolerante a acentos', async () => {
    const withoutAccent = await list({ city: 'bogota e2e' }).expect(200);
    expect(withoutAccent.body.total).toBe(3);
    expect(
      withoutAccent.body.items.map((item: { id: string }) => item.id),
    ).toEqual([openEventId, closedEventId, noDateEventId]);
    for (const item of withoutAccent.body.items) {
      expect(item.establishment.city).toBe('Bogotá E2E');
    }

    const byCode = await list({
      city: 'Bogotá E2E',
      sport: 'futbol',
      pageSize: 48,
    }).expect(200);
    expect(byCode.body.total).toBe(3);

    const byName = await list({ sport: 'Pádel', city: 'medellin e2e' }).expect(
      200,
    );
    expect(byName.body.total).toBe(1);
    expect(byName.body.items[0]).toMatchObject({
      id: padelEventId,
      sport: 'Pádel',
    });

    const noCapability = await list({ city: 'Cartagena E2E' }).expect(200);
    expect(noCapability.body).toMatchObject({ items: [], total: 0, totalPages: 0 });

    const inactiveVenue = await list({ city: 'Santa Marta E2E' }).expect(200);
    expect(inactiveVenue.body).toMatchObject({ items: [], total: 0 });

    expect((await list({ sport: 'balonmano' }).expect(200)).body.total).toBe(0);
  });

  it('pagina por número sin solapar ni inventar páginas', async () => {
    const first = await list({ city: 'Bogotá E2E', page: 1, pageSize: 2 }).expect(
      200,
    );
    expect(first.body).toMatchObject({ page: 1, pageSize: 2, total: 3, totalPages: 2 });
    expect(first.body.items.map((item: { id: string }) => item.id)).toEqual([
      openEventId,
      closedEventId,
    ]);

    const second = await list({ city: 'Bogotá E2E', page: 2, pageSize: 2 }).expect(
      200,
    );
    expect(second.body.items.map((item: { id: string }) => item.id)).toEqual([
      noDateEventId,
    ]);

    const beyond = await list({ city: 'Bogotá E2E', page: 99, pageSize: 2 }).expect(
      200,
    );
    expect(beyond.body.page).toBe(2);
    expect(beyond.body.items).toHaveLength(1);

    for (const query of [
      { page: 0 },
      { pageSize: 0 },
      { pageSize: 49 },
      { page: 'uno' },
      { province: 'Antioquia' },
    ] as Array<Record<string, string | number>>) {
      await list(query).expect(400);
    }
  });

  it('ordena por inicio con las fechas nulas al final', async () => {
    const response = await list({ city: 'Bogotá E2E', pageSize: 48 }).expect(
      200,
    );
    expect(response.body.items.map((item: { id: string }) => item.id)).toEqual([
      openEventId,
      closedEventId,
      noDateEventId,
    ]);
    expect(response.body.items[2].startsAt).toBeNull();
  });

  it('el detalle devuelve el mismo item del catálogo', async () => {
    const page = await list({ city: 'Bogotá E2E', pageSize: 48 }).expect(200);
    const fromList = page.body.items.find(
      (item: { id: string }) => item.id === openEventId,
    );

    const detail = await request(server())
      .get(`${PATH}/${openEventId}`)
      .set('Origin', ORIGIN)
      .expect(200);

    expect(detail.body).toEqual(fromList);
  });

  it('responde el mismo 404 para privado, borrador, sin capacidad, sede suspendida o inexistente', async () => {
    const missing = randomUUID();
    const invisible = [
      privateEventId,
      draftEventId,
      freePlanEventId,
      suspendedEventId,
      missing,
    ];

    const responses = await Promise.all(
      invisible.map((id) =>
        request(server()).get(`${PATH}/${id}`).set('Origin', ORIGIN),
      ),
    );

    // El sobre de error repite la ruta pedida y añade trace/timestamp; lo
    // uniforme es el resto: mismo status, mismo código y mismo mensaje.
    const envelope = (body: Record<string, unknown>) => ({
      type: body.type,
      title: body.title,
      status: body.status,
      code: body.code,
      message: body.message,
    });

    for (const response of responses) {
      expect(response.status).toBe(404);
      expect(envelope(response.body)).toEqual({
        type: 'about:blank',
        title: 'Not Found',
        status: 404,
        code: 'COMPETITION_NOT_FOUND',
        message: 'El evento no existe o no está disponible.',
      });
      const serialized = JSON.stringify(response.body);
      for (const name of [
        `Copa Privada ${suffix}`,
        `Copa Borrador ${suffix}`,
        `Copa Plan Free ${suffix}`,
        `Copa Sede Suspendida ${suffix}`,
      ]) {
        expect(serialized).not.toContain(name);
      }
    }

    const unknown = await request(server())
      .get(`${PATH}/no-es-un-uuid`)
      .set('Origin', ORIGIN)
      .expect(400);
    expect(envelope(unknown.body).code).not.toBe('COMPETITION_NOT_FOUND');
  });

  it('mantiene privadas las rutas de inscripción y de gestión', async () => {
    await request(server())
      .post(`/api/v1/eventos/competencias/${openEventId}/inscripciones`)
      .set('Origin', ORIGIN)
      .send({})
      .expect(401);

    await request(server())
      .post(`/api/v1/eventos/competencias/${openEventId}/equipos`)
      .set('Origin', ORIGIN)
      .send({ name: 'Equipo intruso' })
      .expect(401);

    await request(server())
      .get('/api/v1/eventos/competencias')
      .set('Origin', ORIGIN)
      .expect(401);

    await request(server())
      .get('/api/v1/me/eventos/inscripciones')
      .set('Origin', ORIGIN)
      .expect(401);

    await request(server())
      .post(
        `/api/v1/establishments/${paidEstablishmentId}/eventos/competencias`,
      )
      .set('Authorization', `Bearer ${player.token}`)
      .set('Origin', ORIGIN)
      .send({ name: 'Competencia intrusa', sport: 'futbol' })
      .expect(403);
  });
});
