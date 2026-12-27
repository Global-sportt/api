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
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import {
  AUTHORIZATION_SERVICE,
  PLAN_KIND,
  type AuthorizationService,
} from '@/common/authz/authorization.types';
import { provisionEstablishmentGroups } from '@/common/authz/establishment-groups';
import { RoutePolicyRegistry } from '@/common/authz/route-policy.registry';
import { wallClockToUtc } from '@/common/time/zoned-time';
import { AppConfigService } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';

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
 */

const ORIGIN = 'http://localhost:5173';
const TIMEZONE = 'America/Bogota';
/** Foto y fecha que el cliente edita en `me/profile`; la ficha las publica. */
const PLAYER_AVATAR_URL = 'https://cdn.example.test/users/player/avatar/a1.jpg';
const PLAYER_BIRTH_DATE = '1995-04-23';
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

type PrincipalName = 'player' | 'staffE1' | 'ownerE1' | 'ownerE2';

interface FixtureUser {
  id: string;
  email: string;
  token: string;
}

interface CustomerBody {
  id: string;
  displayName: string | null;
  email: string;
  phone: string | null;
  avatarUrl: string | null;
  birthDate: string | null;
  bookingsCount: number;
  totalSpentMinor: string;
  currency: string;
  lastBookingAt: string;
}

let app: INestApplication;
let prisma: PrismaService;
let e1: string;
let e2: string;
let spaceE1: string;
let spaceE2: string;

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
  options: {
    displayName?: string;
    phone?: string;
    avatarUrl?: string;
    birthDate?: Date;
  } = {},
): Promise<FixtureUser> {
  const profile =
    options.displayName ||
    options.phone ||
    options.avatarUrl ||
    options.birthDate
      ? {
          create: {
            ...(options.displayName ? { displayName: options.displayName } : {}),
            ...(options.phone ? { phone: options.phone } : {}),
            ...(options.avatarUrl ? { avatarUrl: options.avatarUrl } : {}),
            ...(options.birthDate ? { birthDate: options.birthDate } : {}),
          },
        }
      : undefined;
  const user = await prisma.user.create({
    data: {
      email: `customers-${label}-${Date.now()}-${Math.floor(Math.random() * 10000)}@example.test`,
      ...(profile ? { profile } : {}),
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

    await prisma.$transaction(async (tx) => {
      await provisionEstablishmentGroups(tx, e1);
      await provisionEstablishmentGroups(tx, e2);
    });

    users.ownerE1 = await createUser('owner1', playerGroup.id);
    users.staffE1 = await createUser('staff1', playerGroup.id);
    users.ownerE2 = await createUser('owner2', playerGroup.id);
    users.player = await createUser('player', playerGroup.id, {
      displayName: 'Jugador Fiel',
      phone: '+57 300 123 4567',
      avatarUrl: PLAYER_AVATAR_URL,
      birthDate: new Date('1995-04-23T00:00:00.000Z'),
    });

    await addMembership(users.ownerE1.id, e1, 'owner');
    await addMembership(users.staffE1.id, e1, 'staff');
    await addMembership(users.ownerE2.id, e2, 'owner');

    playerIds.a = users.player.id;
    const playerB = await createUser('player2', playerGroup.id, {
      displayName: 'Cliente Dos',
    });
    const playerC = await createUser('player3', playerGroup.id);
    playerIds.b = playerB.id;
    playerIds.c = playerC.id;

    spaceE1 = await createSpace(e1, 'clientes-norte', 'Cancha Norte');
    spaceE2 = await createSpace(e2, 'clientes-sur', 'Cancha Sur');

    const fixtures: Array<{
      establishmentId: string;
      spaceId: string;
      playerId: string;
      startsAt: Date;
      status: BookingStatus;
    }> = [
      // Player A: three bookings in E1 (one cancelled, excluded from the
      // ranking and the accumulated) and a later one in E2 that must never
      // leak into the E1 response.
      {
        establishmentId: e1,
        spaceId: spaceE1,
        playerId: playerIds.a,
        startsAt: at('2026-10-01', 10),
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
      // Player B: one booking in E1 and two later ones in E2.
      {
        establishmentId: e1,
        spaceId: spaceE1,
        playerId: playerIds.b,
        startsAt: at('2026-09-15', 18),
        status: BookingStatus.no_show,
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
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.establishment.deleteMany({
        where: { id: { in: [e1, e2].filter(Boolean) } },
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

  it('devuelve los clientes de la sede rankeados, con acumulado y última reserva', async () => {
    const response = await getCustomers('ownerE1', e1).expect(200);
    const body = response.body as CustomerBody[];

    // Ranking: player A has two non-cancelled bookings (the cancelled one in
    // E1 must not count) and player B one; the accumulated value excludes the
    // cancelled booking too. `byId` sorts the expectation by the randomized
    // UUID so the assertion does not assume playerIds.a < playerIds.b.
    expect(byId(body)).toEqual(
      [
        {
          id: playerIds.a,
          displayName: 'Jugador Fiel',
          email: users.player!.email,
          phone: '****4567',
          avatarUrl: PLAYER_AVATAR_URL,
          birthDate: PLAYER_BIRTH_DATE,
          bookingsCount: 2,
          totalSpentMinor: '100000',
          currency: 'COP',
          lastBookingAt: at('2026-10-12', 9).toISOString(),
        },
        {
          id: playerIds.b,
          displayName: 'Cliente Dos',
          email: expect.any(String),
          phone: null,
          avatarUrl: null,
          birthDate: null,
          bookingsCount: 1,
          totalSpentMinor: '50000',
          currency: 'COP',
          lastBookingAt: at('2026-09-15', 18).toISOString(),
        },
      ].sort((left, right) => left.id.localeCompare(right.id)),
    );

    expect(body.map((customer) => customer.id)).toEqual([
      playerIds.a,
      playerIds.b,
    ]);
    expect(body.map((customer) => customer.id)).not.toContain(playerIds.c);
  });

  it('aísla el agregado: E2 cuenta solo sus reservas y no filtra clientes de E1', async () => {
    const response = await getCustomers('ownerE2', e2).expect(200);
    const body = response.body as CustomerBody[];

    // Ranked by count (desc), accumulated (desc) and last booking (desc).
    expect(body.map((customer) => customer.id)).toEqual([
      playerIds.b,
      playerIds.a,
      playerIds.c,
    ]);
    expect(body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: playerIds.a,
          bookingsCount: 1,
          totalSpentMinor: '50000',
          currency: 'COP',
          lastBookingAt: at('2026-11-20', 8).toISOString(),
        }),
        expect.objectContaining({
          id: playerIds.b,
          bookingsCount: 2,
          totalSpentMinor: '100000',
          currency: 'COP',
          lastBookingAt: at('2026-11-02', 20).toISOString(),
        }),
        expect.objectContaining({
          id: playerIds.c,
          bookingsCount: 1,
          totalSpentMinor: '50000',
          currency: 'COP',
          lastBookingAt: at('2026-10-30', 16).toISOString(),
        }),
      ]),
    );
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
    // The bounded page keeps the ranking, not the first UUID.
    expect(limited.body[0].id).toBe(playerIds.a);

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

  it('rechaza birthDate null en /me/profile con 400 y conserva la fecha', async () => {
    const response = await auth(
      request(server()).patch('/api/v1/me/profile'),
      'player',
    )
      .send({ birthDate: null })
      .expect(400);

    expect(response.body.code).toBe('VALIDATION_ERROR');

    const stored = await prisma.profile.findUnique({
      where: { userId: users.player!.id },
      select: { birthDate: true },
    });
    expect(stored?.birthDate?.toISOString().slice(0, 10)).toBe('1995-04-23');
  });
});
