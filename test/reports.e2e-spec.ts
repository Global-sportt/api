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
 * Monthly report e2e.
 *
 * The fixtures live in a fixed past month (2026-12) so the aggregates never
 * depend on the day the suite runs. Both establishments use different
 * timezones and their bookings sit on the edges of the local month:
 *
 * - 2026-12-31 23:59 local (Bogota) is 2027-01-01T04:59Z: a UTC-based filter
 *   would drop it, so its amount must appear in the cash bucket.
 * - 2026-11-30 23:30 local is 2026-12-01T04:30Z: a UTC-based filter would add
 *   it, so its amount must not appear in the card bucket.
 * - 2027-01-01 00:00 local is the exact exclusive bound and is excluded.
 */

const ORIGIN = 'http://localhost:5173';
const TIMEZONE_E1 = 'America/Bogota';
const TIMEZONE_E2 = 'America/Mexico_City';
const MONTH = '2026-12';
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

type PrincipalName = 'player' | 'staffE1' | 'ownerE1' | 'ownerE2' | 'maestro';

interface FixtureUser {
  id: string;
  email: string;
  token: string;
}

interface MonthlyReportBody {
  month: string;
  period: { from: string; to: string; timezone: string; currency: string };
  summary: {
    nonCancelled: ReportSummaryBody;
    cancelled: ReportSummaryBody;
  };
  bookings: Array<{
    id: string;
    publicCode: string;
    space: { id: string; name: string };
    date: string;
    startTime: string;
    endTime: string;
    startsAt: string;
    endsAt: string;
    customer: { id: string; displayName: string | null; email: string };
    originalMinor: string;
    discountMinor: string;
    finalMinor: string;
    paymentMethod: PaymentMethod;
    status: BookingStatus;
    currency: string;
  }>;
}

interface ReportSummaryBody {
  count: number;
  amountMinor: string;
  byPaymentMethod: Record<
    'cash' | 'transfer' | 'card',
    { count: number; amountMinor: string }
  >;
}

let app: INestApplication;
let prisma: PrismaService;
let e1: string;
let e2: string;
let spaceE1: string;
let spaceE2: string;

const users: Partial<Record<PrincipalName, FixtureUser>> = {};
const bookingIds: Record<string, string> = {};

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

function getMonthly(
  principal: PrincipalName,
  establishmentId: string,
  query = '',
) {
  return auth(
    request(server()).get(
      `/api/v1/establishments/${establishmentId}/reports/monthly${query}`,
    ),
    principal,
  );
}

function at(date: string, hour: number, minute = 0): Date {
  return wallClockToUtc(date, hour * 60 + minute, TIMEZONE_E1).instant;
}

function currentLocalMonth(timezone: string, instant = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(instant);
  const year = parts.find((part) => part.type === 'year')!.value;
  const month = parts.find((part) => part.type === 'month')!.value;
  return `${year}-${month}`;
}

async function createUser(
  label: string,
  playerGroupId: string,
  options: { displayName?: string } = {},
): Promise<FixtureUser> {
  const user = await prisma.user.create({
    data: {
      email: `reports-${label}-${Date.now()}-${Math.floor(Math.random() * 10000)}@example.test`,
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
  key: string;
  establishmentId: string;
  spaceId: string;
  playerId: string;
  startsAt: Date;
  endsAt?: Date;
  status: BookingStatus;
  paymentMethod: PaymentMethod;
  totalMinor: bigint;
  currency: string;
  suffix: string;
}): Promise<void> {
  const booking = await prisma.booking.create({
    data: {
      publicCode: `RPT-${input.suffix}-${input.key}`,
      establishmentId: input.establishmentId,
      spaceId: input.spaceId,
      playerId: input.playerId,
      createdByUserId: input.playerId,
      startsAt: input.startsAt,
      endsAt:
        input.endsAt ?? new Date(input.startsAt.getTime() + 60 * 60 * 1000),
      status: input.status,
      paymentMethod: input.paymentMethod,
      totalMinor: input.totalMinor,
      currency: input.currency,
    },
    select: { id: true },
  });
  bookingIds[input.key] = booking.id;
}

function expectProblem(
  response: request.Response,
  status: number,
  code: string,
): void {
  expect(response.status).toBe(status);
  expect(response.body.code).toBe(code);
}

describe('Resumen mensual por establecimiento (HTTP e2e)', () => {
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
    const adminGroup = await prisma.securityGroup.findFirstOrThrow({
      where: { establishmentId: null, slug: 'platform-admin' },
      select: { id: true },
    });

    e1 = (
      await prisma.establishment.create({
        data: {
          name: `Resumen Norte ${suffix}`,
          slug: `resumen-norte-${suffix}`,
          timezone: TIMEZONE_E1,
          currency: 'COP',
          status: EstablishmentStatus.active,
        },
        select: { id: true },
      })
    ).id;
    e2 = (
      await prisma.establishment.create({
        data: {
          name: `Resumen Sur ${suffix}`,
          slug: `resumen-sur-${suffix}`,
          timezone: TIMEZONE_E2,
          currency: 'MXN',
          status: EstablishmentStatus.active,
        },
        select: { id: true },
      })
    ).id;

    await prisma.$transaction(async (tx) => {
      await provisionEstablishmentGroups(tx, e1);
      await provisionEstablishmentGroups(tx, e2);
    });

    users.ownerE1 = await createUser('owner1', playerGroup.id);
    users.staffE1 = await createUser('staff1', playerGroup.id);
    users.ownerE2 = await createUser('owner2', playerGroup.id);
    users.player = await createUser('player', playerGroup.id, {
      displayName: 'Jugador Resumen',
    });
    users.maestro = await createUser('maestro', adminGroup.id);

    await addMembership(users.ownerE1.id, e1, 'owner');
    await addMembership(users.staffE1.id, e1, 'staff');
    await addMembership(users.ownerE2.id, e2, 'owner');

    spaceE1 = await createSpace(e1, 'resumen-norte', 'Cancha Norte');
    spaceE2 = await createSpace(e2, 'resumen-sur', 'Cancha Sur');

    const base = {
      establishmentId: e1,
      spaceId: spaceE1,
      playerId: users.player.id,
      currency: 'COP',
      suffix,
    };

    // Non-cancelled bookings of the month, one per payment method plus the
    // edges of the local month.
    await createBooking({
      ...base,
      key: 'start',
      startsAt: at('2026-12-01', 23, 59),
      status: BookingStatus.confirmed,
      paymentMethod: PaymentMethod.cash,
      totalMinor: 10_000n,
    });
    await createBooking({
      ...base,
      key: 'cash',
      startsAt: at('2026-12-05', 18),
      status: BookingStatus.confirmed,
      paymentMethod: PaymentMethod.cash,
      totalMinor: 30_000n,
    });
    await createBooking({
      ...base,
      key: 'transfer',
      startsAt: at('2026-12-10', 19),
      status: BookingStatus.completed,
      paymentMethod: PaymentMethod.transfer,
      totalMinor: 40_000n,
    });
    await createBooking({
      ...base,
      key: 'card',
      startsAt: at('2026-12-20', 20),
      status: BookingStatus.no_show,
      paymentMethod: PaymentMethod.card,
      totalMinor: 50_000n,
    });
    // 2026-12-31 23:59 local = 2027-01-01T04:59Z: only a local-month filter
    // keeps it inside December. A one-minute slot keeps it adjacent to (and not
    // overlapping) the 00:00 booking below, as `bookings_no_overlap` requires.
    await createBooking({
      ...base,
      key: 'end',
      startsAt: at('2026-12-31', 23, 59),
      endsAt: new Date(at('2026-12-31', 23, 59).getTime() + 60_000),
      status: BookingStatus.confirmed,
      paymentMethod: PaymentMethod.cash,
      totalMinor: 20_000n,
    });
    // Cancelled bookings keep their original transaction value and method.
    await createBooking({
      ...base,
      key: 'cancelled-cash',
      startsAt: at('2026-12-15', 12),
      status: BookingStatus.cancelled,
      paymentMethod: PaymentMethod.cash,
      totalMinor: 25_000n,
    });
    await createBooking({
      ...base,
      key: 'cancelled-card',
      startsAt: at('2026-12-16', 13),
      status: BookingStatus.cancelled,
      paymentMethod: PaymentMethod.card,
      totalMinor: 10_000n,
    });
    // Exact exclusive bound: 00:00 of the first day of the next local month.
    await createBooking({
      ...base,
      key: 'next-month',
      startsAt: at('2027-01-01', 0),
      status: BookingStatus.confirmed,
      paymentMethod: PaymentMethod.cash,
      totalMinor: 999_999n,
    });
    // 2026-11-30 23:30 local = 2026-12-01T04:30Z: a UTC filter would include it.
    await createBooking({
      ...base,
      key: 'previous-month',
      startsAt: at('2026-11-30', 23, 30),
      status: BookingStatus.confirmed,
      paymentMethod: PaymentMethod.card,
      totalMinor: 888_888n,
    });
    // Another establishment, same local month: must never leak into e1.
    await createBooking({
      key: 'other-establishment',
      establishmentId: e2,
      spaceId: spaceE2,
      playerId: users.player.id,
      startsAt: at('2026-12-08', 10),
      status: BookingStatus.confirmed,
      paymentMethod: PaymentMethod.card,
      totalMinor: 70_000n,
      currency: 'MXN',
      suffix,
    });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.establishment.deleteMany({
        where: { id: { in: [e1, e2].filter(Boolean) } },
      });
      await prisma.user.deleteMany({
        where: {
          id: {
            in: Object.values(users)
              .map((user) => user?.id)
              .filter((id): id is string => typeof id === 'string'),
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
          candidate.path === '/establishments/:establishmentId/reports/monthly',
      );

    expect(route).toMatchObject({
      httpMethod: 'GET',
      controller: 'EstablishmentReportsController',
      policy: 'authorize',
      permission: 'report:read',
    });
  });

  it('resume el mes local de la sede y separa canceladas del valor final', async () => {
    const response = await getMonthly('ownerE1', e1, `?month=${MONTH}`).expect(
      200,
    );
    const body = response.body as MonthlyReportBody;

    expect(body.month).toBe(MONTH);
    expect(body.period).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
      timezone: TIMEZONE_E1,
      currency: 'COP',
    });

    expect(body.summary.nonCancelled).toEqual({
      count: 5,
      amountMinor: '150000',
      byPaymentMethod: {
        cash: { count: 3, amountMinor: '60000' },
        transfer: { count: 1, amountMinor: '40000' },
        card: { count: 1, amountMinor: '50000' },
      },
    });
    expect(body.summary.cancelled).toEqual({
      count: 2,
      amountMinor: '35000',
      byPaymentMethod: {
        cash: { count: 1, amountMinor: '25000' },
        transfer: { count: 0, amountMinor: '0' },
        card: { count: 1, amountMinor: '10000' },
      },
    });
  });

  it('lista todas las reservas del mes, canceladas incluidas, con cancha, fecha, horario y cliente', async () => {
    const response = await getMonthly('ownerE1', e1, `?month=${MONTH}`).expect(
      200,
    );
    const body = response.body as MonthlyReportBody;

    const orderedKeys = [
      'start',
      'cash',
      'transfer',
      'cancelled-cash',
      'cancelled-card',
      'card',
      'end',
    ];
    expect(body.bookings.map((booking) => booking.id)).toEqual(
      orderedKeys.map((key) => bookingIds[key]),
    );
    // Edges of the local month and other establishments stay out.
    expect(body.bookings.map((booking) => booking.id)).not.toContain(
      bookingIds['next-month'],
    );
    expect(body.bookings.map((booking) => booking.id)).not.toContain(
      bookingIds['previous-month'],
    );
    expect(body.bookings.map((booking) => booking.id)).not.toContain(
      bookingIds['other-establishment'],
    );

    expect(
      body.bookings.find((booking) => booking.id === bookingIds.start),
    ).toEqual({
      id: bookingIds.start,
      publicCode: expect.stringContaining('RPT-'),
      space: { id: spaceE1, name: 'Cancha Norte' },
      date: '2026-12-01',
      startTime: '23:59',
      endTime: '00:59',
      startsAt: at('2026-12-01', 23, 59).toISOString(),
      endsAt: new Date(
        at('2026-12-01', 23, 59).getTime() + 60 * 60 * 1000,
      ).toISOString(),
      customer: {
        id: users.player!.id,
        displayName: 'Jugador Resumen',
        email: users.player!.email,
      },
      originalMinor: '10000',
      discountMinor: '0',
      finalMinor: '10000',
      paymentMethod: PaymentMethod.cash,
      status: BookingStatus.confirmed,
      currency: 'COP',
    });

    // A cancelled booking keeps its original transaction value and method.
    expect(
      body.bookings.find((booking) => booking.id === bookingIds['cancelled-cash']),
    ).toMatchObject({
      date: '2026-12-15',
      startTime: '12:00',
      finalMinor: '25000',
      discountMinor: '0',
      paymentMethod: PaymentMethod.cash,
      status: BookingStatus.cancelled,
    });
  });

  it('usa por defecto el mes local actual de la sede', async () => {
    const response = await getMonthly('ownerE1', e1).expect(200);
    const body = response.body as MonthlyReportBody;

    const expected = currentLocalMonth(TIMEZONE_E1);
    expect(body.month).toBe(expected);
    expect(body.period.timezone).toBe(TIMEZONE_E1);
    expect(body.period.from).toBe(`${expected}-01`);
    expect(body.period.to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('aísla las sedes: cada una resume solo sus reservas y su moneda', async () => {
    const response = await getMonthly('ownerE2', e2, `?month=${MONTH}`).expect(
      200,
    );
    const body = response.body as MonthlyReportBody;

    expect(body.period.currency).toBe('MXN');
    expect(body.period.timezone).toBe(TIMEZONE_E2);
    expect(body.summary.nonCancelled).toEqual({
      count: 1,
      amountMinor: '70000',
      byPaymentMethod: {
        cash: { count: 0, amountMinor: '0' },
        transfer: { count: 0, amountMinor: '0' },
        card: { count: 1, amountMinor: '70000' },
      },
    });
    expect(body.summary.cancelled.count).toBe(0);
    expect(body.bookings.map((booking) => booking.id)).toEqual([
      bookingIds['other-establishment'],
    ]);
  });

  it('permite al Maestro (platform-admin) seleccionando la sede', async () => {
    const response = await getMonthly('maestro', e1, `?month=${MONTH}`).expect(
      200,
    );
    expect((response.body as MonthlyReportBody).month).toBe(MONTH);
  });

  it('rechaza al staff de la sede y al cliente', async () => {
    expectProblem(
      await getMonthly('staffE1', e1, `?month=${MONTH}`),
      403,
      'REPORT_FORBIDDEN',
    );
    expectProblem(
      await getMonthly('player', e1, `?month=${MONTH}`),
      403,
      'TENANT_FORBIDDEN',
    );
  });

  it('rechaza al dueño de otra sede sin membresía en la sede', async () => {
    // TenantGuard rejects first: the owner of E2 has no membership in E1, so
    // the request never reaches the report service.
    expectProblem(
      await getMonthly('ownerE2', e1, `?month=${MONTH}`),
      403,
      'TENANT_FORBIDDEN',
    );
  });

  it('valida el mes y la sede', async () => {
    expectProblem(
      await getMonthly('ownerE1', e1, '?month=2026-13'),
      400,
      'VALIDATION_ERROR',
    );
    expectProblem(
      await getMonthly('ownerE1', e1, '?month=12-2026'),
      400,
      'VALIDATION_ERROR',
    );
    expectProblem(
      await getMonthly('ownerE1', MISSING_ESTABLISHMENT, `?month=${MONTH}`),
      404,
      'ESTABLISHMENT_NOT_FOUND',
    );
  });
});
