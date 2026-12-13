import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  BookingStatus,
  GroupScope,
  PaymentMethod,
  SpaceStatus,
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
import { wallClockToUtc } from '../src/common/time/zoned-time';
import { PrismaService } from '../src/prisma/prisma.service';
import { withE2eEstablishmentOnboarding } from './e2e-establishment-body';
import { buildE2eRegisterBody } from './e2e-register-body';

jest.setTimeout(120_000);

const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'frase-segura-2026';
const TIMEZONE = 'America/Bogota';

interface TestUser {
  userId: string;
  email: string;
  token: string;
}

interface EstablishmentBody {
  id: string;
  name: string;
  slug: string;
}

interface Slot {
  startsAt: string;
  endsAt: string;
}

interface LedgerEntry {
  bookingId: string;
  publicCode: string;
  espacio: { id: string; name: string };
  jugador: { id: string; displayName: string | null };
  startsAt: string;
  endsAt: string;
  status: BookingStatus;
  paymentMethod: PaymentMethod;
  totalMinor: string;
  discountMinor: string;
  currency: string;
  cancelledAt: string | null;
}

interface SummaryBody {
  from: string;
  to: string;
  timezone: string;
  currency: string;
  totalBookings: number;
  collected: {
    byMethod: Record<PaymentMethod, { count: number; totalMinor: string }>;
    total: { count: number; totalMinor: string };
  };
  cancelled: {
    byMethod: Record<PaymentMethod, { count: number; totalMinor: string }>;
    total: { count: number; totalMinor: string };
  };
  pendingPayment: { count: number; totalMinor: string };
  expired: { count: number; totalMinor: string };
}

/**
 * PDP double for the default run. With `E2E_REAL_CERBOS=1` the real Cerbos
 * process at 127.0.0.1:3592 evaluates the same policies.
 */
function scopedPdp(): AuthorizationService {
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
      if (scope === 'own') {
        return resource?.playerId === principal.userId;
      }
      return false;
    },
    async plan(principal, resourceKind, action): Promise<QueryPlan> {
      const scope = principal.permissions[`${resourceKind}:${action}`];
      if (!scope) return { kind: PLAN_KIND.ALWAYS_DENIED };
      if (scope === 'platform') return { kind: PLAN_KIND.ALWAYS_ALLOWED };
      if (scope === 'establishment') {
        return {
          kind: PLAN_KIND.CONDITIONAL,
          condition: {
            expression: {
              operator: 'eq',
              operands: [
                { value: principal.establishmentId ?? null },
                { variable: 'request.resource.attr.establishmentId' },
              ],
            },
          },
        };
      }
      if (scope === 'own') {
        return {
          kind: PLAN_KIND.CONDITIONAL,
          condition: {
            expression: {
              operator: 'eq',
              operands: [
                { value: principal.userId },
                { variable: 'request.resource.attr.playerId' },
              ],
            },
          },
        };
      }
      return { kind: PLAN_KIND.ALWAYS_DENIED };
    },
  };
}

let app: INestApplication;
let prisma: PrismaService;
let ipCounter = 900;

function server() {
  return app.getHttpServer();
}

function nextIp(): string {
  ipCounter += 1;
  return `10.90.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

async function registerUser(label: string): Promise<TestUser> {
  const ip = nextIp();
  const email = `e2e-payments-${label}-${Date.now()}-${ipCounter}@example.com`;

  const registered = await request(server())
    .post('/api/v1/auth/register')
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', ip)
    .send(buildE2eRegisterBody(email, PASSWORD, label))
    .expect(201);

  const verificationToken = registered.body?.dev?.verificationToken as
    | string
    | undefined;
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

async function assignPlatformAdmin(userId: string): Promise<void> {
  const group = await prisma.securityGroup.findFirst({
    where: { establishmentId: null, slug: 'platform-admin' },
    select: { id: true },
  });

  if (!group) {
    throw new Error('Falta el grupo global platform-admin; ejecuta el seed.');
  }

  await prisma.userGlobalGroup.create({
    data: { userId, groupId: group.id, groupScope: GroupScope.global },
  });
}

function bearer(builder: request.Test, token: string): request.Test {
  return builder.set('Authorization', `Bearer ${token}`).set('Origin', ORIGIN);
}

async function registerAdmin(): Promise<TestUser> {
  const admin = await registerUser('admin');
  await assignPlatformAdmin(admin.userId);
  return login(admin.email);
}

async function createEstablishment(
  adminToken: string,
  name: string,
  slug: string,
  ownerUserId: string,
): Promise<EstablishmentBody> {
  const response = await bearer(
    request(server())
      .post('/api/v1/admin/establishments')
      .send(
        withE2eEstablishmentOnboarding({
          name,
          slug,
          timezone: TIMEZONE,
          currency: 'COP',
          transferKey: 'llave-transferencia-payments-e2e',
          ownerUserId,
        }),
      ),
    adminToken,
  ).expect(201);

  return response.body as EstablishmentBody;
}

async function addStaff(
  ownerToken: string,
  establishmentId: string,
  userId: string,
): Promise<void> {
  await bearer(
    request(server())
      .post(`/api/v1/establishments/${establishmentId}/memberships`)
      .send({ userId, groupSlug: 'staff' }),
    ownerToken,
  ).expect(201);
}

async function createSpace(
  establishmentId: string,
  slug: string,
  name: string,
): Promise<string> {
  const space = await prisma.space.create({
    data: {
      establishmentId,
      name,
      slug,
      sport: 'futbol',
      slotMinutes: 60,
      bufferMinutes: 0,
      status: SpaceStatus.active,
      operatingHours: {
        create: Array.from({ length: 7 }, (_, dayOfWeek) => ({
          dayOfWeek,
          opensAtMinutes: 8 * 60,
          closesAtMinutes: 20 * 60,
        })),
      },
      priceRules: {
        create: [
          {
            dayOfWeek: null,
            startsAtMinutes: 0,
            endsAtMinutes: 1440,
            amountMinor: 25_000n,
            currency: 'COP',
            priority: 0,
          },
        ],
      },
    },
    select: { id: true },
  });

  return space.id;
}

function localDate(offsetDays: number): string {
  const instant = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

function slotAt(date: string, hour: number, duration = 60): Slot {
  return {
    startsAt: wallClockToUtc(date, hour * 60, TIMEZONE).instant.toISOString(),
    endsAt: wallClockToUtc(date, hour * 60 + duration, TIMEZONE).instant.toISOString(),
  };
}

function createOwnBooking(
  token: string,
  spaceId: string,
  paymentMethod: PaymentMethod,
  slot: Slot,
): request.Test {
  return bearer(
    request(server())
      .post('/api/v1/bookings')
      .send({ spaceId, paymentMethod, ...slot }),
    token,
  );
}

function listPayments(
  token: string,
  establishmentId: string,
  query: Record<string, string> = {},
): request.Test {
  return bearer(
    request(server())
      .get(`/api/v1/establishments/${establishmentId}/payments`)
      .query(query),
    token,
  );
}

function getSummary(
  token: string,
  establishmentId: string,
  query: Record<string, string> = {},
): request.Test {
  return bearer(
    request(server())
      .get(`/api/v1/establishments/${establishmentId}/payments/summary`)
      .query(query),
    token,
  );
}

interface PaginatedLedgerBody {
  items: LedgerEntry[];
  nextCursor: string | null;
  hasMore: boolean;
}

interface RecaudoBody {
  from: string;
  to: string;
  timezone: string;
  currency: string;
  totalsByPaymentMethod: Record<PaymentMethod, { count: number; totalMinor: string }>;
  cancelledInRange: { count: number; totalMinor: string };
  movements: LedgerEntry[];
  nextCursor: string | null;
  hasMore: boolean;
}

function getRecaudo(
  token: string,
  establishmentId: string,
  query: Record<string, string> = {},
): request.Test {
  return bearer(
    request(server())
      .get(`/api/v1/establishments/${establishmentId}/payments/recaudo`)
      .query(query),
    token,
  );
}

describe('Ledger de pagos por sede: listado, resumen y aislamiento (e2e)', () => {
  let admin: TestUser;
  let owner1: TestUser;
  let owner2: TestUser;
  let staff1: TestUser;
  let playerA: TestUser;
  let e1: EstablishmentBody;
  let e2: EstablishmentBody;
  let s1: string;
  let s2: string;

  const day = localDate(1);
  const range = { from: day, to: day };

  let bCash: string;
  let bTransfer: string;
  let bCard: string;
  let bCancelled: string;
  let bOtherSpace: string;
  let bPending: string;
  let bExpired: string;

  let cashPublicCode: string;
  let transferPublicCode: string;
  let cardPublicCode: string;
  let cancelledPublicCode: string;
  let cancelledAt: string;
  let cashSlot: Slot;
  let cancelledSlot: Slot;

  beforeAll(async () => {
    const builder = Test.createTestingModule({ imports: [AppModule] });

    if (process.env.E2E_REAL_CERBOS !== '1') {
      builder.overrideProvider(AUTHORIZATION_SERVICE).useValue(scopedPdp());
    }

    const moduleRef = await builder.compile();
    app = moduleRef.createNestApplication();
    configureApp(app, app.get(AppConfigService), { swagger: false });
    await app.init();
    prisma = app.get(PrismaService);

    await prisma.booking.deleteMany();
    await prisma.establishment.deleteMany();
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "auth_events", "oauth_states", "refresh_tokens", "sessions", "verification_tokens", "oauth_accounts", "profiles", "users" RESTART IDENTITY CASCADE',
    );

    admin = await registerAdmin();
    owner1 = await registerUser('owner1');
    owner2 = await registerUser('owner2');
    staff1 = await registerUser('staff1');
    playerA = await registerUser('playerA');

    e1 = await createEstablishment(
      admin.token,
      'E2E Pagos Norte',
      `e2e-payments-norte-${Date.now()}`,
      owner1.userId,
    );
    e2 = await createEstablishment(
      admin.token,
      'E2E Pagos Sur',
      `e2e-payments-sur-${Date.now()}`,
      owner2.userId,
    );

    await addStaff(owner1.token, e1.id, staff1.userId);

    s1 = await createSpace(e1.id, `pay-s1-${Date.now()}`, 'Cancha 1');
    s2 = await createSpace(e1.id, `pay-s2-${Date.now()}`, 'Cancha 2');

    cashSlot = slotAt(day, 9);
    const createdCash = await createOwnBooking(
      playerA.token,
      s1,
      PaymentMethod.cash,
      cashSlot,
    ).expect(201);
    bCash = createdCash.body.id as string;
    cashPublicCode = createdCash.body.publicCode as string;

    const createdTransfer = await createOwnBooking(
      playerA.token,
      s1,
      PaymentMethod.transfer,
      slotAt(day, 10),
    ).expect(201);
    bTransfer = createdTransfer.body.id as string;
    transferPublicCode = createdTransfer.body.publicCode as string;

    const createdCard = await createOwnBooking(
      playerA.token,
      s1,
      PaymentMethod.card,
      slotAt(day, 11),
    ).expect(201);
    bCard = createdCard.body.id as string;
    cardPublicCode = createdCard.body.publicCode as string;

    // Card bookings are holds until the gateway confirms them. This suite is
    // about the ledger, so the fixture lands the paid outcome directly.
    await prisma.booking.update({
      where: { id: bCard },
      data: { status: BookingStatus.confirmed, expiresAt: null },
    });

    const createdCancelled = await createOwnBooking(
      playerA.token,
      s1,
      PaymentMethod.cash,
      (cancelledSlot = slotAt(day, 12)),
    ).expect(201);
    bCancelled = createdCancelled.body.id as string;
    cancelledPublicCode = createdCancelled.body.publicCode as string;

    const cancelled = await bearer(
      request(server())
        .patch(`/api/v1/establishments/${e1.id}/bookings/${bCancelled}/status`)
        .send({ status: 'cancelled' }),
      staff1.token,
    ).expect(200);
    cancelledAt = cancelled.body.updatedAt as string;

    const createdOtherSpace = await createOwnBooking(
      playerA.token,
      s2,
      PaymentMethod.cash,
      slotAt(day, 9),
    ).expect(201);
    bOtherSpace = createdOtherSpace.body.id as string;

    const pendingSlot = slotAt(day, 13);
    const pending = await prisma.booking.create({
      data: {
        publicCode: `PAY-${Date.now()}-PENDING`,
        establishmentId: e1.id,
        spaceId: s1,
        playerId: playerA.userId,
        createdByUserId: owner1.userId,
        startsAt: new Date(pendingSlot.startsAt),
        endsAt: new Date(pendingSlot.endsAt),
        status: BookingStatus.pending_payment,
        paymentMethod: PaymentMethod.card,
        totalMinor: 25_000n,
        currency: 'COP',
        expiresAt: new Date(Date.now() + 30 * 60_000),
      },
      select: { id: true },
    });
    bPending = pending.id;

    const expiredSlot = slotAt(day, 14);
    const expired = await prisma.booking.create({
      data: {
        publicCode: `PAY-${Date.now()}-EXPIRED`,
        establishmentId: e1.id,
        spaceId: s1,
        playerId: playerA.userId,
        createdByUserId: owner1.userId,
        startsAt: new Date(expiredSlot.startsAt),
        endsAt: new Date(expiredSlot.endsAt),
        status: BookingStatus.expired,
        paymentMethod: PaymentMethod.cash,
        totalMinor: 25_000n,
        currency: 'COP',
      },
      select: { id: true },
    });
    bExpired = expired.id;
  });

  afterAll(async () => {
    await app.close();
  });

  function assertHarnessMovements(rows: LedgerEntry[]): void {
    expect(rows).toHaveLength(7);
    const byId = new Map(rows.map((row) => [row.bookingId, row]));

    expect(byId.get(bCash)).toEqual({
      bookingId: bCash,
      publicCode: cashPublicCode,
      espacio: { id: s1, name: 'Cancha 1' },
      jugador: { id: playerA.userId, displayName: 'E2E playerA' },
      startsAt: cashSlot.startsAt,
      endsAt: cashSlot.endsAt,
      status: BookingStatus.confirmed,
      paymentMethod: PaymentMethod.cash,
      totalMinor: '25000',
      discountMinor: '0',
      currency: 'COP',
      cancelledAt: null,
    });

    expect(byId.get(bTransfer)).toMatchObject({
      paymentMethod: PaymentMethod.transfer,
      publicCode: transferPublicCode,
      cancelledAt: null,
    });
    expect(byId.get(bCard)).toMatchObject({
      paymentMethod: PaymentMethod.card,
      publicCode: cardPublicCode,
      status: BookingStatus.confirmed,
    });
    expect(byId.get(bCancelled)).toEqual({
      bookingId: bCancelled,
      publicCode: cancelledPublicCode,
      espacio: { id: s1, name: 'Cancha 1' },
      jugador: { id: playerA.userId, displayName: 'E2E playerA' },
      startsAt: cancelledSlot.startsAt,
      endsAt: cancelledSlot.endsAt,
      status: BookingStatus.cancelled,
      paymentMethod: PaymentMethod.cash,
      totalMinor: '25000',
      discountMinor: '0',
      currency: 'COP',
      cancelledAt,
    });
    expect(byId.get(bOtherSpace)).toMatchObject({
      bookingId: bOtherSpace,
      espacio: { id: s2, name: 'Cancha 2' },
    });
    expect(byId.get(bPending)).toMatchObject({
      status: BookingStatus.pending_payment,
      paymentMethod: PaymentMethod.card,
      cancelledAt: null,
    });
    expect(byId.get(bExpired)).toMatchObject({
      status: BookingStatus.expired,
      paymentMethod: PaymentMethod.cash,
      cancelledAt: null,
    });

    // All monetary amounts are strings, never JSON numbers.
    for (const row of rows) {
      expect(row.totalMinor).toBe('25000');
      expect(typeof row.totalMinor).toBe('string');
      expect(row.discountMinor).toBe('0');
      expect(typeof row.discountMinor).toBe('string');
    }
  }

  it('lista todas las reservas del rango, incluidas las canceladas', async () => {
    const response = await listPayments(owner1.token, e1.id, {
      ...range,
      limit: '100',
    }).expect(200);
    const listPage = response.body as PaginatedLedgerBody;
    assertHarnessMovements(listPage.items);
    expect(listPage.hasMore).toBe(false);
  });

  it('pagina movimientos con limit y cursor hasta completar el rango', async () => {
    const collected: LedgerEntry[] = [];
    let cursor: string | undefined;
    let pages = 0;

    while (pages < 10) {
      const query: Record<string, string> = { ...range, limit: '3' };
      if (cursor) query.cursor = cursor;
      const response = await listPayments(owner1.token, e1.id, query).expect(
        200,
      );
      const page = response.body as PaginatedLedgerBody;
      collected.push(...page.items);
      pages += 1;
      if (!page.hasMore) {
        expect(page.nextCursor).toBeNull();
        break;
      }
      expect(page.nextCursor).toEqual(expect.any(String));
      cursor = page.nextCursor!;
    }

    expect(pages).toBeGreaterThan(1);
    assertHarnessMovements(collected);
  });

  it('rechaza un cursor con bookingId inválido con 400', async () => {
    const badCursor = Buffer.from(
      JSON.stringify({
        startsAt: cashSlot.startsAt,
        bookingId: 'not-a-uuid',
      }),
      'utf8',
    ).toString('base64url');

    const response = await listPayments(owner1.token, e1.id, {
      ...range,
      cursor: badCursor,
    }).expect(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('filtra por estado, método de pago y cancha', async () => {
    const cancelled = await listPayments(owner1.token, e1.id, {
      ...range,
      status: 'cancelled',
    }).expect(200);
    const cancelledPage = cancelled.body as PaginatedLedgerBody;
    expect(cancelledPage.items).toHaveLength(1);
    expect(cancelledPage.items[0]).toMatchObject({
      bookingId: bCancelled,
      status: BookingStatus.cancelled,
      cancelledAt,
    });

    const transfers = await listPayments(owner1.token, e1.id, {
      ...range,
      paymentMethod: 'transfer',
    }).expect(200);
    const transfersPage = transfers.body as PaginatedLedgerBody;
    expect(transfersPage.items).toHaveLength(1);
    expect(transfersPage.items[0]?.bookingId).toBe(bTransfer);

    const secondSpace = await listPayments(owner1.token, e1.id, {
      ...range,
      spaceId: s2,
    }).expect(200);
    const spacePage = secondSpace.body as PaginatedLedgerBody;
    expect(spacePage.items).toHaveLength(1);
    expect(spacePage.items[0]?.bookingId).toBe(bOtherSpace);
  });

  it('exponen recaudo con movimientos y totales cobrados por método en una respuesta', async () => {
    const response = await getRecaudo(owner1.token, e1.id, {
      ...range,
      limit: '100',
    }).expect(200);
    const body = response.body as RecaudoBody;

    expect(body.from).toBe(range.from);
    expect(body.to).toBe(range.to);
    expect(body.timezone).toBe(TIMEZONE);
    assertHarnessMovements(body.movements);
    expect(body.totalsByPaymentMethod).toEqual({
      cash: { count: 2, totalMinor: '50000' },
      transfer: { count: 1, totalMinor: '25000' },
      card: { count: 1, totalMinor: '25000' },
    });

    const transferOnly = await getRecaudo(owner1.token, e1.id, {
      ...range,
      paymentMethod: 'transfer',
    }).expect(200);
    const filtered = transferOnly.body as RecaudoBody;
    expect(filtered.movements).toHaveLength(1);
    expect(filtered.movements[0]?.paymentMethod).toBe(PaymentMethod.transfer);
    expect(filtered.totalsByPaymentMethod.transfer).toEqual({
      count: 1,
      totalMinor: '25000',
    });
    expect(filtered.totalsByPaymentMethod.cash.count).toBe(2);
  });

  it('resume cobrado por método, canceladas, pending_payment y expired', async () => {
    const response = await getSummary(staff1.token, e1.id, range).expect(200);
    const summary = response.body as SummaryBody;

    expect(summary).toEqual({
      from: day,
      to: day,
      timezone: TIMEZONE,
      currency: 'COP',
      totalBookings: 7,
      collected: {
        byMethod: {
          cash: { count: 2, totalMinor: '50000' },
          transfer: { count: 1, totalMinor: '25000' },
          card: { count: 1, totalMinor: '25000' },
        },
        total: { count: 4, totalMinor: '100000' },
      },
      cancelled: {
        byMethod: {
          cash: { count: 1, totalMinor: '25000' },
          transfer: { count: 0, totalMinor: '0' },
          card: { count: 0, totalMinor: '0' },
        },
        total: { count: 1, totalMinor: '25000' },
      },
      pendingPayment: { count: 1, totalMinor: '25000' },
      expired: { count: 1, totalMinor: '25000' },
    });

    const collectedMethods = Object.values(summary.collected.byMethod);
    expect(
      collectedMethods.reduce((total, method) => total + method.count, 0),
    ).toBe(summary.collected.total.count);
    expect(
      collectedMethods
        .reduce((total, method) => total + BigInt(method.totalMinor), 0n)
        .toString(),
    ).toBe(summary.collected.total.totalMinor);
  });

  it('permite owner, staff y platform-admin; rechaza jugador y otra sede', async () => {
    await listPayments(owner1.token, e1.id, range).expect(200);
    await getSummary(owner1.token, e1.id, range).expect(200);
    await getSummary(staff1.token, e1.id, range).expect(200);

    const adminList = await listPayments(admin.token, e1.id, range).expect(200);
    const adminPage = adminList.body as PaginatedLedgerBody;
    expect(adminPage.items).toHaveLength(7);
    await getSummary(admin.token, e1.id, range).expect(200);

    const player = await listPayments(playerA.token, e1.id, range).expect(403);
    expect(player.body.code).toBe('TENANT_FORBIDDEN');

    const otherTenant = await listPayments(owner2.token, e1.id, range).expect(
      403,
    );
    expect(otherTenant.body.code).toBe('TENANT_FORBIDDEN');

    await getSummary(owner2.token, e1.id, range).expect(403);

    const recaudoPlayer = await getRecaudo(playerA.token, e1.id, range).expect(403);
    expect(recaudoPlayer.body.code).toBe('TENANT_FORBIDDEN');

    const recaudoOtherTenant = await getRecaudo(owner2.token, e1.id, range).expect(403);
    expect(recaudoOtherTenant.body.code).toBe('TENANT_FORBIDDEN');

    const unknown = await listPayments(
      admin.token,
      '00000000-0000-4000-8000-000000000000',
      range,
    ).expect(404);
    expect(unknown.body.code).toBe('ESTABLISHMENT_NOT_FOUND');

    // E2 exists but has no bookings; admin may read its empty ledger.
    const empty = await listPayments(admin.token, e2.id, range).expect(200);
    expect(empty.body as PaginatedLedgerBody).toEqual({
      items: [],
      nextCursor: null,
      hasMore: false,
    });
  });

  it('valida el rango de fechas con 400', async () => {
    const inverted = await listPayments(owner1.token, e1.id, {
      from: day,
      to: '2026-01-01',
    }).expect(400);
    expect(inverted.body.code).toBe('VALIDATION_ERROR');

    const impossible = await getSummary(owner1.token, e1.id, {
      from: '2026-02-30',
      to: day,
    }).expect(400);
    expect(impossible.body.code).toBe('VALIDATION_ERROR');
  });
});
