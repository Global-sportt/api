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
import { wallClockToUtc } from '@/common/time/zoned-time';
import { AppConfigService } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';

jest.setTimeout(90_000);

/**
 * Interacción reservas (descuento persistido) → informes y recaudo.
 *
 * Un código de descuento deja en la reserva tres importes: `totalMinor` es el
 * final cobrado, `discountMinor` lo restado y el original se reconstruye como
 * `totalMinor + discountMinor`. Este suite comprueba que el resumen mensual y
 * el ledger de pagos exponen esos tres valores con el mismo formato (string de
 * unidades menores) y que los totales por método suman el importe final, no el
 * original. Las canceladas conservan descuento y valor original.
 */

const ORIGIN = 'http://localhost:5173';
const TIMEZONE = 'America/Bogota';
const MONTH = '2026-12';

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

type PrincipalName = 'owner' | 'staff' | 'player' | 'outsider';

interface FixtureUser {
  id: string;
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
    date: string;
    startTime: string;
    originalMinor: string;
    discountMinor: string;
    finalMinor: string;
    paymentMethod: PaymentMethod;
    status: BookingStatus;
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

interface LedgerEntryBody {
  bookingId: string;
  totalMinor: string;
  discountMinor: string;
  paymentMethod: PaymentMethod;
  status: BookingStatus;
}

interface RecaudoBody {
  from: string;
  to: string;
  timezone: string;
  currency: string;
  totalsByPaymentMethod: Record<
    'cash' | 'transfer' | 'card',
    { count: number; totalMinor: string }
  >;
  cancelledInRange: { count: number; totalMinor: string };
  movements: LedgerEntryBody[];
}

let app: INestApplication;
let prisma: PrismaService;
let establishmentId: string;
let otherEstablishmentId: string;
let spaceId: string;

const users: Partial<Record<PrincipalName, FixtureUser>> = {};
const bookings: Record<string, string> = {};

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

function at(date: string, hour: number, minute = 0): Date {
  return wallClockToUtc(date, hour * 60 + minute, TIMEZONE).instant;
}

async function createUser(
  label: string,
  playerGroupId: string,
  displayName?: string,
): Promise<FixtureUser> {
  const user = await prisma.user.create({
    data: {
      email: `integ-${label}-${Date.now()}-${Math.floor(Math.random() * 10000)}@example.test`,
      ...(displayName ? { profile: { create: { displayName } } } : {}),
    },
    select: { id: true },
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
  establishment: string,
  slug: 'owner' | 'staff',
): Promise<void> {
  const group = await prisma.securityGroup.findFirstOrThrow({
    where: { establishmentId: establishment, slug },
    select: { id: true },
  });
  const membership = await prisma.membership.create({
    data: { userId, establishmentId: establishment, status: MembershipStatus.active },
    select: { id: true },
  });
  await prisma.membershipGroup.create({
    data: {
      membershipId: membership.id,
      groupId: group.id,
      establishmentId: establishment,
    },
  });
}

async function createBooking(input: {
  key: string;
  establishmentId?: string;
  spaceId?: string;
  playerId?: string;
  startsAt: Date;
  status: BookingStatus;
  paymentMethod: PaymentMethod;
  totalMinor: bigint;
  discountMinor?: bigint;
  discountCode?: string;
  discountPercent?: number;
  currency?: string;
}): Promise<void> {
  const booking = await prisma.booking.create({
    data: {
      publicCode: `INT-${input.key}-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      establishmentId: input.establishmentId ?? establishmentId,
      spaceId: input.spaceId ?? spaceId,
      playerId: input.playerId ?? users.player!.id,
      createdByUserId: users.player!.id,
      startsAt: input.startsAt,
      endsAt: new Date(input.startsAt.getTime() + 60 * 60 * 1000),
      status: input.status,
      paymentMethod: input.paymentMethod,
      totalMinor: input.totalMinor,
      discountMinor: input.discountMinor ?? 0n,
      discountCode: input.discountCode ?? null,
      discountPercent: input.discountPercent ?? null,
      currency: input.currency ?? 'COP',
    },
    select: { id: true },
  });
  bookings[input.key] = booking.id;
}

function expectProblem(
  response: request.Response,
  status: number,
  code: string,
): void {
  expect(response.status).toBe(status);
  expect(response.body.code).toBe(code);
}

function getMonthly(principal: PrincipalName, establishment = establishmentId) {
  return auth(
    request(server()).get(
      `/api/v1/establishments/${establishment}/reports/monthly?month=${MONTH}`,
    ),
    principal,
  );
}

function getRecaudo(principal: PrincipalName, establishment = establishmentId) {
  return auth(
    request(server()).get(
      `/api/v1/establishments/${establishment}/payments/recaudo?from=2026-12-01&to=2026-12-31`,
    ),
    principal,
  );
}

describe('Descuento de reservas en informes y recaudo (HTTP e2e)', () => {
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

    establishmentId = (
      await prisma.establishment.create({
        data: {
          name: `Integración Comercial ${suffix}`,
          slug: `integracion-comercial-${suffix}`,
          timezone: TIMEZONE,
          currency: 'COP',
          status: EstablishmentStatus.active,
        },
        select: { id: true },
      })
    ).id;
    otherEstablishmentId = (
      await prisma.establishment.create({
        data: {
          name: `Integración Otra ${suffix}`,
          slug: `integracion-otra-${suffix}`,
          timezone: TIMEZONE,
          currency: 'COP',
          status: EstablishmentStatus.active,
        },
        select: { id: true },
      })
    ).id;

    await prisma.$transaction(async (tx) => {
      await provisionEstablishmentGroups(tx, establishmentId);
      await provisionEstablishmentGroups(tx, otherEstablishmentId);
    });

    users.owner = await createUser('owner', playerGroup.id);
    users.staff = await createUser('staff', playerGroup.id);
    users.player = await createUser('player', playerGroup.id, 'Jugador Integración');
    users.outsider = await createUser('outsider', playerGroup.id);

    await addMembership(users.owner.id, establishmentId, 'owner');
    await addMembership(users.staff.id, establishmentId, 'staff');

    spaceId = (
      await prisma.space.create({
        data: {
          establishmentId,
          slug: `integracion-cancha-${suffix}`,
          name: 'Cancha Integración',
          sport: 'futbol',
        },
        select: { id: true },
      })
    ).id;

    await prisma.discountCode.create({
      data: {
        establishmentId,
        code: 'INTEG10',
        percentage: 10,
        validFrom: at('2026-11-01', 0),
        validUntil: at('2027-01-01', 0),
        createdByUserId: users.owner.id,
      },
    });

    // Original 30000 - 10% = 27000 final.
    await createBooking({
      key: 'discounted',
      startsAt: at('2026-12-05', 18),
      status: BookingStatus.confirmed,
      paymentMethod: PaymentMethod.cash,
      totalMinor: 27_000n,
      discountMinor: 3_000n,
      discountCode: 'INTEG10',
      discountPercent: 10,
    });
    // Sin descuento: original = final.
    await createBooking({
      key: 'plain',
      startsAt: at('2026-12-10', 19),
      status: BookingStatus.completed,
      paymentMethod: PaymentMethod.transfer,
      totalMinor: 20_000n,
    });
    // Cancelada con descuento: conserva original (50000), descuento y final.
    await createBooking({
      key: 'cancelled',
      startsAt: at('2026-12-06', 12),
      status: BookingStatus.cancelled,
      paymentMethod: PaymentMethod.card,
      totalMinor: 45_000n,
      discountMinor: 5_000n,
      discountCode: 'INTEG10',
      discountPercent: 10,
    });
    // 23:59 local del último día: solo un filtro por zona de la sede lo deja
    // dentro de diciembre.
    await createBooking({
      key: 'month-edge',
      startsAt: at('2026-12-31', 23, 59),
      status: BookingStatus.confirmed,
      paymentMethod: PaymentMethod.cash,
      totalMinor: 1_000n,
    });
    // Otra sede: nunca debe aparecer en los agregados ni en el ledger de e1.
    await createBooking({
      key: 'other-establishment',
      establishmentId: otherEstablishmentId,
      spaceId: (
        await prisma.space.create({
          data: {
            establishmentId: otherEstablishmentId,
            slug: `integracion-otra-${suffix}`,
            name: 'Cancha Otra',
            sport: 'futbol',
          },
          select: { id: true },
        })
      ).id,
      startsAt: at('2026-12-08', 10),
      status: BookingStatus.confirmed,
      paymentMethod: PaymentMethod.card,
      totalMinor: 999_999n,
    });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.establishment.deleteMany({
        where: { id: { in: [establishmentId, otherEstablishmentId].filter(Boolean) } },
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

  it('el resumen mensual reconstruye original, descuento y final guardados', async () => {
    const response = await getMonthly('owner').expect(200);
    const body = response.body as MonthlyReportBody;

    expect(body.month).toBe(MONTH);
    expect(body.period).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
      timezone: TIMEZONE,
      currency: 'COP',
    });

    const discounted = body.bookings.find(
      (booking) => booking.id === bookings.discounted,
    );
    expect(discounted).toMatchObject({
      date: '2026-12-05',
      startTime: '18:00',
      originalMinor: '30000',
      discountMinor: '3000',
      finalMinor: '27000',
      paymentMethod: PaymentMethod.cash,
      status: BookingStatus.confirmed,
    });

    const plain = body.bookings.find((booking) => booking.id === bookings.plain);
    expect(plain).toMatchObject({
      originalMinor: '20000',
      discountMinor: '0',
      finalMinor: '20000',
    });

    // El borde local del mes entra; la otra sede no.
    const edge = body.bookings.find(
      (booking) => booking.id === bookings['month-edge'],
    );
    expect(edge).toMatchObject({ date: '2026-12-31', startTime: '23:59' });
    expect(body.bookings.map((booking) => booking.id)).not.toContain(
      bookings['other-establishment'],
    );
  });

  it('los totales por método suman el importe final y separan canceladas', async () => {
    const body = (await getMonthly('owner').expect(200))
      .body as MonthlyReportBody;

    expect(body.summary.nonCancelled).toEqual({
      count: 3,
      amountMinor: '48000',
      byPaymentMethod: {
        cash: { count: 2, amountMinor: '28000' },
        transfer: { count: 1, amountMinor: '20000' },
        card: { count: 0, amountMinor: '0' },
      },
    });
    expect(body.summary.cancelled).toEqual({
      count: 1,
      amountMinor: '45000',
      byPaymentMethod: {
        cash: { count: 0, amountMinor: '0' },
        transfer: { count: 0, amountMinor: '0' },
        card: { count: 1, amountMinor: '45000' },
      },
    });
  });

  it('una cancelación conserva el descuento y el valor original', async () => {
    const body = (await getMonthly('owner').expect(200))
      .body as MonthlyReportBody;

    const cancelled = body.bookings.find(
      (booking) => booking.id === bookings.cancelled,
    );
    expect(cancelled).toMatchObject({
      originalMinor: '50000',
      discountMinor: '5000',
      finalMinor: '45000',
      paymentMethod: PaymentMethod.card,
      status: BookingStatus.cancelled,
    });
  });

  it('el ledger de recaudo expone discountMinor con el mismo formato string', async () => {
    const response = await getRecaudo('owner').expect(200);
    const body = response.body as RecaudoBody;

    expect(body.timezone).toBe(TIMEZONE);
    expect(body.currency).toBe('COP');
    expect(body.totalsByPaymentMethod).toEqual({
      cash: { count: 2, totalMinor: '28000' },
      transfer: { count: 1, totalMinor: '20000' },
      card: { count: 0, totalMinor: '0' },
    });
    expect(body.cancelledInRange).toEqual({ count: 1, totalMinor: '45000' });
    expect(body.movements).toHaveLength(4);

    const discounted = body.movements.find(
      (movement) => movement.bookingId === bookings.discounted,
    );
    expect(discounted).toMatchObject({
      totalMinor: '27000',
      discountMinor: '3000',
      paymentMethod: PaymentMethod.cash,
    });
    // Igual que el frontend (`cliente-cu-resumen/src/api/payments.ts`):
    // original = totalMinor + discountMinor, ambos como string.
    expect(typeof discounted!.totalMinor).toBe('string');
    expect(typeof discounted!.discountMinor).toBe('string');
    expect(
      BigInt(discounted!.totalMinor) + BigInt(discounted!.discountMinor),
    ).toBe(30_000n);

    const plain = body.movements.find(
      (movement) => movement.bookingId === bookings.plain,
    );
    expect(plain).toMatchObject({ totalMinor: '20000', discountMinor: '0' });

    expect(
      body.movements.map((movement) => movement.bookingId),
    ).not.toContain(bookings['other-establishment']);
  });

  it('solo el dueño ve el resumen mensual', async () => {
    expectProblem(await getMonthly('staff'), 403, 'REPORT_FORBIDDEN');
    expectProblem(await getMonthly('player'), 403, 'TENANT_FORBIDDEN');
    expectProblem(await getMonthly('outsider'), 403, 'TENANT_FORBIDDEN');
  });
});
