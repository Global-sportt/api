import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  BookingStatus,
  EstablishmentStatus,
  GroupScope,
  MembershipStatus,
  PaymentMethod,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { sign } from 'jsonwebtoken';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import {
  AUTHORIZATION_SERVICE,
  PLAN_KIND,
  type AuthorizationService,
} from '../src/common/authz/authorization.types';
import { provisionEstablishmentGroups } from '../src/common/authz/establishment-groups';
import { RoutePolicyRegistry } from '../src/common/authz/route-policy.registry';
import { wallClockToUtc } from '../src/common/time/zoned-time';
import { AppConfigService } from '../src/config/app-config.service';
import { PrismaService } from '../src/prisma/prisma.service';

jest.setTimeout(90_000);

/**
 * Establishment customers e2e ("Clientes fieles").
 *
 * Fixtures are written directly with Prisma. The list is derived from
 * `bookings`, so the suite creates three players with bookings split between
 * two establishments: the counts and the last booking of each response can
 * only be right if the `establishmentId` filter holds. A player's booking in
 * the other establishment uses a later date on purpose, so a leaked row would
 * also change `lastBookingAt`.
 *
 * Player A has three bookings in E1, one of them cancelled on the most recent
 * date. A correct response counts 2 for A and uses Oct 12 as `lastBookingAt`,
 * which drops A behind B (2 bookings, last on Oct 20); counting the cancelled
 * row would give A 3 bookings and timestamping it would win A the tie-break,
 * so either bug flips the expected order.
 *
 * A third establishment holds the ranking fixtures: a leader with 3 bookings,
 * a runner-up with 2 (and a later last booking, so a bug sorting by date
 * first would flip them), and three players tied at 1 booking. The latest of
 * the tied bookings belongs to the player with the largest UUID, so
 * `lastBookingAt` desc must win over `playerId` asc; the other two share the
 * same date and are ordered by id asc.
 */

const ORIGIN = 'http://localhost:5173';
const TIMEZONE = 'America/Bogota';
const MISSING_ESTABLISHMENT = '00000000-0000-4000-8000-000000000000';

const scopePdp: AuthorizationService = {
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
  async plan() {
    return { kind: PLAN_KIND.ALWAYS_DENIED };
  },
};

type PrincipalName = 'player' | 'staffE1' | 'ownerE1' | 'ownerE2' | 'ownerE3';

interface FixtureUser {
  id: string;
  email: string;
  token: string;
}

interface CustomerBody {
  rank: number;
  id: string;
  displayName: string | null;
  email: string;
  bookingsCount: number;
  lastBookingAt: string;
}

let app: INestApplication;
let prisma: PrismaService;
let e1: string;
let e2: string;
let e3: string;
let spaceE1: string;
let spaceE2: string;
let spaceE3: string;
let spaceE3b: string;
let rankingOrder: string[];

const users: Partial<Record<PrincipalName, FixtureUser>> = {};
const playerIds: Record<'a' | 'b' | 'c', string> = { a: '', b: '', c: '' };

function server() {
  return app.getHttpServer();
}

function tokenFor(userId: string): string {
  return sign(
    { sub: userId, sid: randomUUID(), typ: 'access' },
    process.env.JWT_ACCESS_SECRET as string,
    {
      algorithm: 'HS256',
      issuer: process.env.JWT_ISSUER,
      audience: process.env.JWT_AUDIENCE,
      expiresIn: 900,
      jwtid: randomUUID(),
    },
  );
}

function auth(
  requestBuilder: request.Test,
  principal: PrincipalName,
): request.Test {
  const user = users[principal];
  if (!user) throw new Error(`Falta el fixture ${principal}`);
  return requestBuilder
    .set('Authorization', `Bearer ${user.token}`)
    .set('Origin', ORIGIN);
}

function getCustomers(
  principal: PrincipalName,
  establishmentId: string,
  query = '',
) {
  return auth(
    request(server()).get(
      `/api/v1/establishments/${establishmentId}/customers${query}`,
    ),
    principal,
  );
}

function at(date: string, hour: number, minute = 0): Date {
  return wallClockToUtc(date, hour * 60 + minute, TIMEZONE).instant;
}

async function createUser(
  label: string,
  playerGroupId: string,
  options: { displayName?: string } = {},
): Promise<FixtureUser> {
  const user = await prisma.user.create({
    data: {
      email: `customers-${label}-${Date.now()}-${Math.floor(Math.random() * 10000)}@example.test`,
      ...(options.displayName
        ? { profile: { create: { displayName: options.displayName } } }
        : {}),
    },
    select: { id: true, email: true },
  });

  await prisma.userGlobalGroup.create({
    data: {
      userId: user.id,
      groupId: playerGroupId,
      groupScope: GroupScope.global,
    },
  });

  return { ...user, token: tokenFor(user.id) };
}

async function addMembership(
  userId: string,
  establishmentId: string,
  slug: 'owner' | 'staff',
): Promise<void> {
  const group = await prisma.securityGroup.findFirstOrThrow({
    where: { establishmentId, slug },
    select: { id: true },
  });
  const membership = await prisma.membership.create({
    data: { userId, establishmentId, status: MembershipStatus.active },
    select: { id: true },
  });
  await prisma.membershipGroup.create({
    data: { membershipId: membership.id, groupId: group.id, establishmentId },
  });
}

async function createSpace(
  establishmentId: string,
  slug: string,
  name: string,
): Promise<string> {
  const space = await prisma.space.create({
    data: { establishmentId, slug, name, sport: 'futbol' },
    select: { id: true },
  });
  return space.id;
}

async function createBooking(input: {
  establishmentId: string;
  spaceId: string;
  playerId: string;
  startsAt: Date;
  status: BookingStatus;
  publicCode: string;
}): Promise<void> {
  await prisma.booking.create({
    data: {
      publicCode: input.publicCode,
      establishmentId: input.establishmentId,
      spaceId: input.spaceId,
      playerId: input.playerId,
      createdByUserId: input.playerId,
      startsAt: input.startsAt,
      endsAt: new Date(input.startsAt.getTime() + 60 * 60 * 1000),
      status: input.status,
      paymentMethod: PaymentMethod.cash,
      totalMinor: 50000n,
      currency: 'COP',
    },
  });
}

function expectProblem(
  response: request.Response,
  status: number,
  code: string,
): void {
  expect(response.status).toBe(status);
  expect(response.body.code).toBe(code);
}

function byId(customers: CustomerBody[]): CustomerBody[] {
  return [...customers].sort((left, right) => left.id.localeCompare(right.id));
}

describe('Clientes fieles por establecimiento (HTTP e2e)', () => {
  beforeAll(async () => {
    const builder = Test.createTestingModule({ imports: [AppModule] });

    if (process.env.E2E_REAL_CERBOS !== '1') {
      builder.overrideProvider(AUTHORIZATION_SERVICE).useValue(scopePdp);
    }

    const moduleRef = await builder.compile();
    app = moduleRef.createNestApplication();
    configureApp(app, app.get(AppConfigService), { swagger: false });
    await app.init();
    prisma = app.get(PrismaService);

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const playerGroup = await prisma.securityGroup.findFirstOrThrow({
      where: { establishmentId: null, slug: 'player' },
      select: { id: true },
    });

    const e1Row = await prisma.establishment.create({
      data: {
        name: `Clientes Norte ${suffix}`,
        slug: `clientes-norte-${suffix}`,
        timezone: TIMEZONE,
        currency: 'COP',
        status: EstablishmentStatus.active,
      },
      select: { id: true },
    });
    const e3Row = await prisma.establishment.create({
      data: {
        name: `Clientes Ranking ${suffix}`,
        slug: `clientes-ranking-${suffix}`,
        timezone: TIMEZONE,
        currency: 'COP',
        status: EstablishmentStatus.active,
      },
      select: { id: true },
    });
    const e2Row = await prisma.establishment.create({
      data: {
        name: `Clientes Sur ${suffix}`,
        slug: `clientes-sur-${suffix}`,
        timezone: TIMEZONE,
        currency: 'COP',
        status: EstablishmentStatus.active,
      },
      select: { id: true },
    });
    e1 = e1Row.id;
    e2 = e2Row.id;
    e3 = e3Row.id;

    await prisma.$transaction(async (tx) => {
      await provisionEstablishmentGroups(tx, e1);
      await provisionEstablishmentGroups(tx, e2);
      await provisionEstablishmentGroups(tx, e3);
    });

    users.ownerE1 = await createUser('owner1', playerGroup.id);
    users.staffE1 = await createUser('staff1', playerGroup.id);
    users.ownerE2 = await createUser('owner2', playerGroup.id);
    users.player = await createUser('player', playerGroup.id, {
      displayName: 'Jugador Fiel',
    });

    await addMembership(users.ownerE1.id, e1, 'owner');
    await addMembership(users.staffE1.id, e1, 'staff');
    await addMembership(users.ownerE2.id, e2, 'owner');
    users.ownerE3 = await createUser('owner3', playerGroup.id);
    await addMembership(users.ownerE3.id, e3, 'owner');

    playerIds.a = users.player.id;
    const playerB = await createUser('player2', playerGroup.id, {
      displayName: 'Cliente Dos',
    });
    const playerC = await createUser('player3', playerGroup.id);
    playerIds.b = playerB.id;
    playerIds.c = playerC.id;

    spaceE1 = await createSpace(e1, 'clientes-norte', 'Cancha Norte');
    spaceE2 = await createSpace(e2, 'clientes-sur', 'Cancha Sur');
    spaceE3 = await createSpace(e3, 'clientes-ranking', 'Cancha Ranking');
    // The two tied players share the exact same last booking instant; they
    // need different spaces because `bookings_no_overlap` forbids two
    // overlapping bookings on the same space.
    spaceE3b = await createSpace(e3, 'clientes-ranking-b', 'Cancha Ranking B');

    const fixtures: Array<{
      establishmentId: string;
      spaceId: string;
      playerId: string;
      startsAt: Date;
      status: BookingStatus;
    }> = [
      // Player A: three bookings in E1, one of them cancelled on the most
      // recent date (CU-17tj301jmkk). The cancelled row must not count nor set
      // lastBookingAt; a later booking in E2 must never leak into E1 either.
      {
        establishmentId: e1,
        spaceId: spaceE1,
        playerId: playerIds.a,
        startsAt: at('2026-10-25', 10),
        status: BookingStatus.cancelled,
      },
      {
        establishmentId: e1,
        spaceId: spaceE1,
        playerId: playerIds.a,
        startsAt: at('2026-10-05', 11),
        status: BookingStatus.confirmed,
      },
      {
        establishmentId: e1,
        spaceId: spaceE1,
        playerId: playerIds.a,
        startsAt: at('2026-10-12', 9),
        status: BookingStatus.completed,
      },
      {
        establishmentId: e2,
        spaceId: spaceE2,
        playerId: playerIds.a,
        startsAt: at('2026-11-20', 8),
        status: BookingStatus.confirmed,
      },
      // Player B: two bookings in E1 (the latest, Oct 20, outranks A once A's
      // cancelled row is excluded) and two later ones in E2.
      {
        establishmentId: e1,
        spaceId: spaceE1,
        playerId: playerIds.b,
        startsAt: at('2026-09-15', 18),
        status: BookingStatus.no_show,
      },
      {
        establishmentId: e1,
        spaceId: spaceE1,
        playerId: playerIds.b,
        startsAt: at('2026-10-20', 18),
        status: BookingStatus.confirmed,
      },
      {
        establishmentId: e2,
        spaceId: spaceE2,
        playerId: playerIds.b,
        startsAt: at('2026-11-01', 19),
        status: BookingStatus.confirmed,
      },
      {
        establishmentId: e2,
        spaceId: spaceE2,
        playerId: playerIds.b,
        startsAt: at('2026-11-02', 20),
        status: BookingStatus.completed,
      },
      // Player C: only exists in E2, so E1 must not list it at all.
      {
        establishmentId: e2,
        spaceId: spaceE2,
        playerId: playerIds.c,
        startsAt: at('2026-10-30', 16),
        status: BookingStatus.confirmed,
      },
    ];

    let index = 0;
    for (const fixture of fixtures) {
      index += 1;
      await createBooking({
        ...fixture,
        publicCode: `CUST-${suffix}-${index}`,
      });
    }

    // Ranking fixtures in E3. The leader has 3 bookings but an older last
    // booking than the runner-up (2), so ordering by date before count would
    // be visible. The tied trio is assigned dates from their ids: the largest
    // id gets the newest booking, which id asc alone would put last.
    const rankLead = await createUser('rank1', playerGroup.id, {
      displayName: 'Líder Ranking',
    });
    const rankSecond = await createUser('rank2', playerGroup.id, {
      displayName: 'Segundo Ranking',
    });
    const tied: FixtureUser[] = [];
    for (const label of ['rank3', 'rank4', 'rank5']) {
      tied.push(await createUser(label, playerGroup.id));
    }
    const tiedIds = tied.map((user) => user.id).sort();
    const tieLatestId = tiedIds[2];
    const tieEarliestIds = tiedIds.slice(0, 2);

    rankingOrder = [
      rankLead.id,
      rankSecond.id,
      tieLatestId,
      ...tieEarliestIds,
    ];

    const rankingFixtures: Array<{
      playerId: string;
      spaceId: string;
      startsAt: Date;
    }> = [
      {
        playerId: rankLead.id,
        spaceId: spaceE3,
        startsAt: at('2026-10-01', 9),
      },
      {
        playerId: rankLead.id,
        spaceId: spaceE3,
        startsAt: at('2026-10-02', 9),
      },
      {
        playerId: rankLead.id,
        spaceId: spaceE3,
        startsAt: at('2026-10-03', 9),
      },
      {
        playerId: rankSecond.id,
        spaceId: spaceE3,
        startsAt: at('2026-10-05', 9),
      },
      {
        playerId: rankSecond.id,
        spaceId: spaceE3,
        startsAt: at('2026-10-06', 9),
      },
      {
        playerId: tieLatestId,
        spaceId: spaceE3,
        startsAt: at('2026-11-05', 10),
      },
      {
        playerId: tieEarliestIds[0],
        spaceId: spaceE3,
        startsAt: at('2026-10-20', 10),
      },
      {
        playerId: tieEarliestIds[1],
        spaceId: spaceE3b,
        startsAt: at('2026-10-20', 10),
      },
    ];

    for (const fixture of rankingFixtures) {
      index += 1;
      await createBooking({
        establishmentId: e3,
        spaceId: fixture.spaceId,
        playerId: fixture.playerId,
        startsAt: fixture.startsAt,
        status: BookingStatus.confirmed,
        publicCode: `CUST-${suffix}-R${index}`,
      });
    }
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.establishment.deleteMany({
        where: { id: { in: [e1, e2, e3].filter(Boolean) } },
      });
      await prisma.user.deleteMany({
        where: {
          id: {
            in: [
              ...Object.values(users)
                .map((user) => user?.id)
                .filter((id): id is string => typeof id === 'string'),
              playerIds.b,
              playerIds.c,
              ...(rankingOrder ?? []),
            ].filter(Boolean),
          },
        },
      });
    }
    if (app) await app.close();
  });

  it('registra la ruta con report:read en el inventario de arranque', () => {
    const route = app
      .get(RoutePolicyRegistry)
      .inventory()
      .find(
        (candidate) =>
          candidate.path === '/establishments/:establishmentId/customers',
      );

    expect(route).toMatchObject({
      httpMethod: 'GET',
      controller: 'EstablishmentCustomersController',
      policy: 'authorize',
      permission: 'report:read',
    });
  });

  it('devuelve los clientes de la sede con cantidad, última reserva y rank', async () => {
    const response = await getCustomers('ownerE1', e1).expect(200);
    const body = response.body as CustomerBody[];

    // A has 3 bookings in E1 but one is cancelled: it counts 2 and drops to
    // rank 2 behind B, whose last booking (Oct 20) is more recent than A's
    // last non-cancelled one (Oct 12). Counting or timestamping the cancelled
    // Oct 25 row would leave A at rank 1 with 3 bookings.
    expect(body).toEqual([
      {
        rank: 1,
        id: playerIds.b,
        displayName: 'Cliente Dos',
        email: expect.any(String),
        bookingsCount: 2,
        lastBookingAt: at('2026-10-20', 18).toISOString(),
      },
      {
        rank: 2,
        id: playerIds.a,
        displayName: 'Jugador Fiel',
        email: users.player!.email,
        bookingsCount: 2,
        lastBookingAt: at('2026-10-12', 9).toISOString(),
      },
    ]);
    expect(body.map((customer) => customer.id)).not.toContain(playerIds.c);
  });

  it('aísla el agregado: E2 cuenta solo sus reservas y desempata por última reserva', async () => {
    const response = await getCustomers('ownerE2', e2).expect(200);
    const body = response.body as CustomerBody[];

    // B leads with 2 bookings. A and C tie at 1 and A wins the tie-break
    // because its last booking (Nov 20) is more recent than C's (Oct 30).
    expect(body).toEqual([
      {
        rank: 1,
        id: playerIds.b,
        displayName: 'Cliente Dos',
        email: expect.any(String),
        bookingsCount: 2,
        lastBookingAt: at('2026-11-02', 20).toISOString(),
      },
      {
        rank: 2,
        id: playerIds.a,
        displayName: 'Jugador Fiel',
        email: users.player!.email,
        bookingsCount: 1,
        lastBookingAt: at('2026-11-20', 8).toISOString(),
      },
      {
        rank: 3,
        id: playerIds.c,
        displayName: null,
        email: expect.any(String),
        bookingsCount: 1,
        lastBookingAt: at('2026-10-30', 16).toISOString(),
      },
    ]);
  });

  it('ordena por cantidad desc, desempata por última reserva y por id, y numera 1..n', async () => {
    const response = await getCustomers('ownerE3', e3).expect(200);
    const body = response.body as CustomerBody[];

    expect(body.map((customer) => customer.id)).toEqual(rankingOrder);
    expect(body.map((customer) => customer.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(body.map((customer) => customer.bookingsCount)).toEqual([
      3, 2, 1, 1, 1,
    ]);
    expect(body.map((customer) => customer.lastBookingAt)).toEqual([
      at('2026-10-03', 9).toISOString(),
      at('2026-10-06', 9).toISOString(),
      at('2026-11-05', 10).toISOString(),
      at('2026-10-20', 10).toISOString(),
      at('2026-10-20', 10).toISOString(),
    ]);
  });

  it('limit devuelve el top-N del ranking y conserva los ranks 1..n', async () => {
    const response = await getCustomers('ownerE3', e3, '?limit=2').expect(200);
    const body = response.body as CustomerBody[];

    expect(body.map((customer) => customer.id)).toEqual(
      rankingOrder.slice(0, 2),
    );
    expect(body.map((customer) => customer.rank)).toEqual([1, 2]);
  });

  it('permite al staff de la sede y devuelve el mismo listado que al dueño', async () => {
    const owner = await getCustomers('ownerE1', e1).expect(200);
    const staff = await getCustomers('staffE1', e1).expect(200);

    expect(byId(staff.body as CustomerBody[])).toEqual(
      byId(owner.body as CustomerBody[]),
    );
  });

  it('rechaza al jugador sin membresía y al dueño de otra sede', async () => {
    expectProblem(await getCustomers('player', e1), 403, 'TENANT_FORBIDDEN');
    expectProblem(await getCustomers('ownerE2', e1), 403, 'TENANT_FORBIDDEN');
    expectProblem(await getCustomers('ownerE1', e2), 403, 'TENANT_FORBIDDEN');
  });

  it('responde 404 cuando la sede no existe', async () => {
    expectProblem(
      await getCustomers('ownerE1', MISSING_ESTABLISHMENT),
      404,
      'ESTABLISHMENT_NOT_FOUND',
    );
  });

  it('aplica el tope de paginación y valida limit', async () => {
    const limited = await getCustomers('ownerE1', e1, '?limit=1').expect(200);
    expect(limited.body).toHaveLength(1);
    // The page keeps the top of the ranking, not the first id.
    expect(limited.body[0]).toMatchObject({
      rank: 1,
      id: playerIds.b,
      bookingsCount: 2,
    });

    expectProblem(
      await getCustomers('ownerE1', e1, '?limit=0'),
      400,
      'VALIDATION_ERROR',
    );
    expectProblem(
      await getCustomers('ownerE1', e1, '?limit=101'),
      400,
      'VALIDATION_ERROR',
    );
  });
});
