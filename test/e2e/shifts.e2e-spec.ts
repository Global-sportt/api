import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  BookingReminderStatus,
  BookingStatus,
  GroupScope,
  NotificationPushKind,
  NotificationPushStatus,
  PaymentMethod,
  SpaceStatus,
} from '@prisma/client';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { assertShiftGrants } from '@/common/authz/authz-provisioning';
import { SYSTEM_KEY_STAFF } from '@/common/authz/permissions';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { AppConfigService } from '@/config/app-config.service';
import {
  AUTHORIZATION_SERVICE,
  AUTHZ_PERMISSION_RESOLVER,
  PLAN_KIND,
  type AuthorizationService,
  type QueryPlan,
} from '@/common/authz/authorization.types';
import { wallClockToUtc } from '@/common/time/zoned-time';
import { lockEstablishmentDay } from '@/common/db/advisory-lock';
import { BookingRemindersService } from '@/modules/bookings/booking-reminders.service';
import { NotificationOutboxService } from '@/modules/bookings/notification-outbox.service';
import { ShiftsService } from '@/modules/shifts/shifts.service';
import { AppLogger } from '@/common/logging/app-logger.service';
import { PrismaService } from '@/prisma/prisma.service';
import { withE2eEstablishmentOnboarding } from './support/e2e-establishment-body';
import { buildE2eRegisterBody } from './support/e2e-register-body';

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

interface ShiftBody {
  id: string;
  establishmentId: string;
  date: string;
  startsAt: string;
  endsAt: string;
  status: 'open' | 'closed';
  responsibleUserId: string;
  openedByUserId: string;
  closedAt: string | null;
  closedByUserId: string | null;
  closes: Array<{
    id: string;
    closedAt: string;
    closedByUserId: string;
    responsibleUserId: string;
    reopenedAt: string | null;
    reopenedByUserId: string | null;
    bookingsCount: number;
    noShowCount: number;
    cancelledCount: number;
    totalMinor: string;
    adjustmentsTotalMinor: string;
    currency: string;
    paymentTotals: Array<{
      paymentMethod: string;
      bookingsCount: number;
      totalMinor: string;
    }>;
    adjustments: Array<{
      paymentMethod: string;
      amountMinor: string;
      reason: string;
    }>;
  }>;
}

interface Slot {
  startsAt: string;
  endsAt: string;
}

/** PDP double del run por defecto; con E2E_REAL_CERBOS=1 decide Cerbos. */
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
let reminders: BookingRemindersService;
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
  const email = `e2e-shifts-${label}-${Date.now()}-${ipCounter}@example.com`;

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
          transferKey: 'llave-transferencia-e2e',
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
          closesAtMinutes: 22 * 60,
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

function openShift(
  token: string,
  establishmentId: string,
  body: {
    date: string;
    startTime: string;
    endTime: string;
    responsibleUserId: string;
  },
): request.Test {
  return bearer(
    request(server())
      .post(`/api/v1/establishments/${establishmentId}/shifts`)
      .send(body),
    token,
  );
}

function closeShift(
  token: string,
  establishmentId: string,
  shiftId: string,
  body: Record<string, unknown> = {},
): request.Test {
  return bearer(
    request(server())
      .post(`/api/v1/establishments/${establishmentId}/shifts/${shiftId}/close`)
      .send({ openingVersion: 1, withdrawalsTotalMinor: '500', cashSalesMinor: '25000', countedCashMinor: 0, ...body }),
    token,
  );
}

function reopenShift(
  token: string,
  establishmentId: string,
  shiftId: string,
  body: Record<string, unknown> = {},
): request.Test {
  return bearer(
    request(server())
      .post(`/api/v1/establishments/${establishmentId}/shifts/${shiftId}/reopen`)
      .send(body),
    token,
  );
}

function reassignShift(
  token: string,
  establishmentId: string,
  shiftId: string,
  responsibleUserId: string,
  openingVersion: number,
): request.Test {
  return bearer(
    request(server())
      .patch(
        `/api/v1/establishments/${establishmentId}/shifts/${shiftId}/responsible`,
      )
      .send({ responsibleUserId, openingVersion }),
    token,
  );
}

function listShifts(
  token: string,
  establishmentId: string,
  from: string,
  to: string,
): request.Test {
  return bearer(
    request(server())
      .get(`/api/v1/establishments/${establishmentId}/shifts`)
      .query({ from, to }),
    token,
  );
}

function createOwnBooking(
  token: string,
  spaceId: string,
  slot: Slot,
): request.Test {
  return bearer(
    request(server())
      .post('/api/v1/bookings')
      .send({ spaceId, paymentMethod: PaymentMethod.cash, ...slot }),
    token,
  );
}

function closeDay(
  token: string,
  establishmentId: string,
  date: string,
  overrideOpenShifts?: boolean,
): request.Test {
  return bearer(
    request(server())
      .post(`/api/v1/establishments/${establishmentId}/day-closes`)
      .send(
        overrideOpenShifts === undefined
          ? { date }
          : { date, overrideOpenShifts },
      ),
    token,
  );
}

async function insertBooking(
  establishmentId: string,
  input: {
    spaceId: string;
    playerId: string;
    createdByUserId: string;
    startsAt: Date;
    endsAt: Date;
    status?: BookingStatus;
    publicCode: string;
  },
): Promise<string> {
  const booking = await prisma.booking.create({
    data: {
      publicCode: input.publicCode,
      establishmentId,
      spaceId: input.spaceId,
      playerId: input.playerId,
      createdByUserId: input.createdByUserId,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      status: input.status ?? BookingStatus.confirmed,
      paymentMethod: PaymentMethod.cash,
      totalMinor: 25_000n,
      currency: 'COP',
    },
    select: { id: true },
  });

  return booking.id;
}

describe('Turnos por sede: solape, responsable congelado y cierre (e2e)', () => {
  let admin: TestUser;
  let owner1: TestUser;
  let owner2: TestUser;
  let staff1: TestUser;
  let staff2: TestUser;
  let playerA: TestUser;
  let playerB: TestUser;
  let e1: EstablishmentBody;
  let e2: EstablishmentBody;
  let s1: string;
  let s2: string;

  const day = localDate(3);
  const shiftStart = slotAt(day, 10).startsAt;
  const shiftEnd = slotAt(day, 14).startsAt;

  let shift1Id: string;
  let cashCountId: string;
  let firstCloseId: string;
  let coveredBookingId: string;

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
    reminders = app.get(BookingRemindersService);

    await prisma.booking.deleteMany();
    await prisma.establishment.deleteMany();
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "auth_events", "oauth_states", "refresh_tokens", "sessions", "verification_tokens", "oauth_accounts", "profiles", "users" RESTART IDENTITY CASCADE',
    );

    admin = await registerAdmin();
    owner1 = await registerUser('owner1');
    owner2 = await registerUser('owner2');
    staff1 = await registerUser('staff1');
    staff2 = await registerUser('staff2');
    playerA = await registerUser('playerA');
    playerB = await registerUser('playerB');

    e1 = await createEstablishment(
      admin.token,
      'E2E Turnos Norte',
      `e2e-shifts-norte-${Date.now()}`,
      owner1.userId,
    );
    e2 = await createEstablishment(
      admin.token,
      'E2E Turnos Sur',
      `e2e-shifts-sur-${Date.now()}`,
      owner2.userId,
    );

    await addStaff(owner1.token, e1.id, staff1.userId);
    await addStaff(owner1.token, e1.id, staff2.userId);
    await addStaff(owner2.token, e2.id, staff1.userId);

    s1 = await createSpace(e1.id, `sh-s1-${Date.now()}`, 'Cancha 1');
    s2 = await createSpace(e1.id, `sh-s2-${Date.now()}`, 'Cancha 2');
  });

  afterAll(async () => {
    await app.close();
  });

  it('detecta una sede pendiente de reconciliación aunque las demás estén completas', async () => {
    await assertShiftGrants(prisma);
    await expect(prisma.$transaction(async (tx) => {
      const deleted = await tx.securityGroupPermission.deleteMany({
        where: {
          group: { establishmentId: e2.id, systemKey: SYSTEM_KEY_STAFF },
          permission: { code: 'shift:close' },
        },
      });
      expect(deleted.count).toBe(1);
      await assertShiftGrants(tx);
      throw new Error('La verificación ignoró la sede incompleta');
    })).rejects.toThrow('Permisos de caja incompletos o excesivos en sede ' + e2.id);
    await assertShiftGrants(prisma);
  });

  it.each(['shift:open', 'shift:reopen', 'shift:reassign', 'establishment:update'])(
    'detecta el permiso excesivo %s del personal',
    async (code) => {
      await expect(prisma.$transaction(async (tx) => {
        const group = await tx.securityGroup.findFirstOrThrow({
          where: { establishmentId: e2.id, systemKey: SYSTEM_KEY_STAFF },
        });
        const permission = await tx.permission.findFirstOrThrow({ where: { code } });
        await tx.securityGroupPermission.create({
          data: { groupId: group.id, permissionId: permission.id, scope: 'establishment' },
        });
        await assertShiftGrants(tx);
        throw new Error('No se detectó el permiso excesivo');
      })).rejects.toThrow('Permisos de caja incompletos o excesivos en sede ' + e2.id);
    },
  );

  it('permite corregir el fondo histórico sin reemplazar la foto original', async () => {
    const opened = await openShift(owner2.token, e2.id, {
      date: localDate(5), startTime: '08:00', endTime: '09:00',
      responsibleUserId: staff1.userId,
    }).expect(201);
    const id = opened.body.id as string;
    const totals = { withdrawalsTotalMinor: '0', cashSalesMinor: '0' };
    const original = await closeShift(owner2.token, e2.id, id, totals).expect(200);
    const closeId = original.body.closes[0].id as string;
    await prisma.shiftClose.update({
      where: { id: closeId },
      data: { countedCashMinor: null, cashDifferenceMinor: null },
    });
    await reopenShift(owner2.token, e2.id, id, { closeId }).expect(409);
    const reopened = await reopenShift(owner2.token, e2.id, id, {
      closeId, verifiedOpeningCashMinor: 3000,
    }).expect(200);
    expect(reopened.body.openingCashMinor).toBe('3000');
    expect(reopened.body.closes[0]).toMatchObject({
      id: closeId, openingCashMinor: '0', countedCashMinor: null,
      verifiedOpeningCashMinor: '3000', reopenedByUserId: owner2.userId,
    });
    const corrected = await closeShift(owner2.token, e2.id, id, {
      ...totals, openingVersion: reopened.body.openingVersion, countedCashMinor: 3000,
    }).expect(200);
    expect(corrected.body.closes[0].cashDifferenceMinor).toBe('0');
    await reopenShift(owner2.token, e2.id, id, { closeId: corrected.body.closes[0].id, verifiedOpeningCashMinor: 0 }).expect(400);
  });

  it.each([true, false])('serializa la venta y el cierre (venta primero = %s)', async (saleFirst) => {
    const date = localDate(saleFirst ? 6 : 7);
    const opened = await openShift(owner1.token, e1.id, {
      date, startTime: '10:00', endTime: '14:00', responsibleUserId: staff1.userId,
    }).expect(201);
    const id = opened.body.id as string;
    const sale = createOwnBooking(playerB.token, s1, slotAt(date, 11));
    const close = closeShift(owner1.token, e1.id, id, {
      cashSalesMinor: '0', withdrawalsTotalMinor: '0',
    });
    const pending: Promise<request.Response>[] = [];
    // Retener el día hasta observar las dos peticiones en la cola real de PostgreSQL.
    await prisma.$transaction(async (tx) => {
      await lockEstablishmentDay(tx, e1.id, date);
      for (const req of saleFirst ? [sale, close] : [close, sale]) {
        pending.push(req.then((response) => response));
        const deadline = Date.now() + 3000;
        for (;;) {
          const [row] = await tx.$queryRaw<Array<{ waiting: number }>>`
            SELECT count(*)::int AS waiting FROM pg_locks
            WHERE locktype = 'advisory' AND NOT granted AND objsubid = 2
              AND classid = hashtext(${e1.id})::oid AND objid = hashtext(${date})::oid
          `;
          if (row.waiting === pending.length) break;
          if (Date.now() >= deadline) throw new Error('La petición no tomó el bloqueo diario');
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      }
    }, { timeout: 10000 });
    const [first, second] = await Promise.all(pending);
    expect(first.status).toBe(saleFirst ? 201 : 200);
    expect(second.status).toBe(409);
    expect(second.body.code).toBe(saleFirst ? 'SHIFT_OPENING_CHANGED' : 'SHIFT_ALREADY_CLOSED');
    if (saleFirst) {
      const retry = await closeShift(owner1.token, e1.id, id, {
        openingVersion: 2, withdrawalsTotalMinor: '0', cashSalesMinor: '25000', countedCashMinor: 25000,
      }).expect(200);
      expect(retry.body.closes[0].cashSalesMinor).toBe('25000');
    } else {
      expect(await prisma.booking.count({
        where: { spaceId: s1, startsAt: new Date(slotAt(date, 11).startsAt) },
      })).toBe(0);
    }
  });

  it('conserva el conteo exacto por encima del rango seguro de JavaScript', async () => {
    const opened = await openShift(owner1.token, e1.id, {
      date: localDate(13), startTime: '10:00', endTime: '14:00', responsibleUserId: staff1.userId,
    }).expect(201);
    const id = opened.body.id as string;
    const totals = { withdrawalsTotalMinor: '0', cashSalesMinor: '0', countedCashMinor: '9223372036854775807' };
    const draft = await closeShift(staff1.token, e1.id, id, totals).expect(202);
    const result = await closeShift(owner1.token, e1.id, id, {
      ...totals, cashCountId: draft.body.pendingCashCountId,
      adjustments: [{ paymentMethod: 'cash', amountMinor: -2, reason: 'Ajuste' }],
    }).expect(200);
    expect(result.body.closes[0]).toMatchObject({
      countedCashMinor: totals.countedCashMinor, declaredCashMinor: totals.countedCashMinor,
      expectedCashMinor: '-2', cashDifferenceMinor: '9223372036854775809',
    });
    const detail = await app.get(ShiftsService).get(e1.id, id);
    const history = await listShifts(owner1.token, e1.id, localDate(13), localDate(13)).expect(200);
    for (const shift of [detail, history.body[0] as typeof detail]) {
      expect(shift.expectedCashMinor).toBe('-2');
      expect(shift.closes[0].cashDifferenceMinor).toBe('9223372036854775809');
    }
  });

  it('invalida conteos sin enviar aunque otra venta reponga el mismo efectivo', async () => {
    const date = localDate(11);
    const opened = await openShift(owner1.token, e1.id, {
      date, startTime: '10:00', endTime: '14:00', responsibleUserId: staff1.userId,
    }).expect(201);
    const id = opened.body.id as string;
    const sale = await createOwnBooking(playerB.token, s1, slotAt(date, 10)).expect(201);
    const observed = await prisma.shift.findUniqueOrThrow({ where: { id } });
    const count = {
      openingVersion: observed.openingVersion, cashSalesMinor: '25000',
      withdrawalsTotalMinor: '0', countedCashMinor: 25000,
    };
    await prisma.booking.update({
      where: { id: sale.body.id as string }, data: { status: BookingStatus.cancelled },
    });
    await createOwnBooking(playerB.token, s1, slotAt(date, 11)).expect(201);
    for (const actor of [staff1, owner1]) {
      const stale = await closeShift(actor.token, e1.id, id, count).expect(409);
      expect(stale.body.code).toBe('SHIFT_OPENING_CHANGED');
    }
    const current = await prisma.shift.findUniqueOrThrow({ where: { id } });
    expect(current).toMatchObject({ status: 'open', cashCountId: null, openingVersion: count.openingVersion + 2 });
    await closeShift(owner1.token, e1.id, id, { ...count, openingVersion: current.openingVersion }).expect(200);
  });

  it('invalida la declaración al vender o cancelar, pero no al conservar el mismo efectivo', async () => {
    const date = localDate(8);
    const opened = await openShift(owner1.token, e1.id, {
      date, startTime: '10:00', endTime: '14:00', responsibleUserId: staff1.userId,
    }).expect(201);
    const id = opened.body.id as string;
    const empty = { withdrawalsTotalMinor: '0', cashSalesMinor: '0' };
    const full = { ...empty, openingVersion: 2, cashSalesMinor: '25000', countedCashMinor: 25000 };
    const draft = await closeShift(staff1.token, e1.id, id, empty).expect(202);
    const sale = await createOwnBooking(playerB.token, s1, slotAt(date, 11)).expect(201);
    const stale = await closeShift(owner1.token, e1.id, id, {
      ...full, cashCountId: draft.body.pendingCashCountId,
    }).expect(409);
    expect(stale.body.code).toBe('SHIFT_COUNT_CHANGED');
    const fresh = await closeShift(staff1.token, e1.id, id, full).expect(202);
    const where = { id: sale.body.id as string };
    const readCount = () => prisma.shift.findUniqueOrThrow({
      where: { id },
      select: { cashCountId: true, declaredCashMinor: true, declaredAt: true },
    });
    const before = await readCount();
    expect(before).toEqual({
      cashCountId: fresh.body.pendingCashCountId, declaredCashMinor: 25000n, declaredAt: expect.any(Date),
    });
    await prisma.booking.update({ where, data: { status: BookingStatus.checked_in } });
    expect(await readCount()).toEqual(before);
    await prisma.booking.update({ where, data: { status: BookingStatus.cancelled } });
    expect(await prisma.shift.findUniqueOrThrow({ where: { id } })).toMatchObject({
      cashCountId: null, declaredAt: null, declaredCashMinor: null,
    });
    await closeShift(owner1.token, e1.id, id, { ...empty, openingVersion: 3 }).expect(200);
  });

  it('permite eliminar la cuenta receptora y conserva la identidad registrada al retirar', async () => {
    const opened = await openShift(owner1.token, e1.id, {
      date: localDate(10), startTime: '08:00', endTime: '09:00',
      responsibleUserId: staff1.userId,
    }).expect(201);
    const shiftId = opened.body.id as string;
    const recipient = await prisma.user.create({
      data: {
        email: randomUUID() + '@example.com',
        memberships: { create: { establishmentId: e1.id, status: 'active' } },
      },
    });
    const key = randomUUID();
    const withdrawById = (withdrawnByUserId: string) => bearer(
      request(server())
        .post(`/api/v1/establishments/${e1.id}/shifts/${shiftId}/withdrawals`)
        .set('Idempotency-Key', key)
        .send({ openingVersion: 1, amountMinor: 10, withdrawnByUserId }),
      owner1.token,
    );
    const result = await withdrawById(recipient.id.toUpperCase()).expect(201);
    const retry = await withdrawById(recipient.id).expect(201);
    expect(retry.body.id).toBe(result.body.id);
    expect(await prisma.shiftWithdrawal.count({ where: { shiftId } })).toBe(1);
    const conflict = await withdrawById(staff1.userId).expect(409);
    expect(conflict.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    await prisma.user.delete({ where: { id: recipient.id } });
    expect(await prisma.shiftWithdrawal.findUniqueOrThrow({ where: { id: result.body.id as string } }))
      .toMatchObject({
        withdrawnByUserId: null, withdrawnByName: 'Cuenta ' + recipient.id, recordedByUserId: owner1.userId,
      });
  });

  it.each(['get', 'list'] as const)('%s no mezcla un retiro posterior con ventas nuevas', async (method) => {
    const date = localDate(method === 'get' ? 4 : 5);
    const opened = await openShift(owner1.token, e1.id, {
      date, startTime: '10:00', endTime: '14:00', responsibleUserId: staff1.userId,
    }).expect(201);
    const id = opened.body.id as string;
    // Intercalar dos commits reales entre la lectura del turno y la de reservas.
    const reader = prisma.$extends({
      query: {
        booking: {
          async findMany({ args, query }) {
            await bearer(
              request(server()).post(`/api/v1/establishments/${e1.id}/shifts/${id}/withdrawals`)
                .set('Idempotency-Key', randomUUID())
                .send({ openingVersion: 1, amountMinor: 50, withdrawnByName: 'Caja' }),
              owner1.token,
            ).expect(201);
            await createOwnBooking(playerB.token, s1, slotAt(date, 11)).expect(201);
            return query(args);
          },
        },
      },
    });
    const service = new ShiftsService(
      reader as unknown as PrismaService, app.get(AppLogger),
      app.get(AUTHZ_PERMISSION_RESOLVER), app.get(AUTHORIZATION_SERVICE),
    );
    const snapshot = method === 'get'
      ? await service.get(e1.id, id)
      : (await service.list(e1.id, { from: date, to: date })).find((row) => row.id === id);
    expect(snapshot).toMatchObject({
      cashSalesMinor: '0', withdrawalsTotalMinor: '0', expectedCashMinor: '0',
    });
    expect(await app.get(ShiftsService).get(e1.id, id)).toMatchObject({
      cashSalesMinor: '25000', withdrawalsTotalMinor: '50', expectedCashMinor: '24950',
    });
  });

  it('rechaza un conteo anterior aunque el responsable vuelva a ser el mismo', async () => {
    const opened = await openShift(owner1.token, e1.id, {
      date: localDate(12),
      startTime: '16:00',
      endTime: '17:00',
      responsibleUserId: staff1.userId,
    }).expect(201);
    const id = (opened.body as ShiftBody).id;
    const first = await reassignShift(owner1.token, e1.id, id, staff2.userId, 1).expect(200);
    expect(first.body.openingVersion).toBe(2);
    const back = await reassignShift(owner1.token, e1.id, id, staff1.userId, 2).expect(200);
    expect(back.body.openingVersion).toBe(3);
    const totals = { cashSalesMinor: '0', withdrawalsTotalMinor: '0' };
    const late = await closeShift(staff1.token, e1.id, id, { ...totals, openingVersion: 1 }).expect(409);
    expect(late.body.code).toBe('SHIFT_OPENING_CHANGED');
    const current = { ...totals, openingVersion: 3 };
    const count = await closeShift(staff1.token, e1.id, id, current).expect(202);
    await closeShift(owner1.token, e1.id, id, {
      ...current, cashCountId: count.body.pendingCashCountId,
    }).expect(200);
  });

  it('abre un turno con hora local y lo expone en el listado', async () => {
    const response = await openShift(owner1.token, e1.id, {
      date: day,
      startTime: '10:00',
      endTime: '14:00',
      responsibleUserId: staff1.userId,
    }).expect(201);

    const body = response.body as ShiftBody;
    shift1Id = body.id;

    expect(body).toMatchObject({
      establishmentId: e1.id,
      date: day,
      status: 'open',
      responsibleUserId: staff1.userId,
      openedByUserId: owner1.userId,
      closedAt: null,
      closedByUserId: null,
      closes: [],
    });
    expect(new Date(body.startsAt).toISOString()).toBe(shiftStart);
    expect(new Date(body.endsAt).toISOString()).toBe(shiftEnd);

    const list = await listShifts(staff1.token, e1.id, day, day).expect(200);
    expect(
      (list.body as ShiftBody[]).map((shift) => shift.id),
    ).toContain(shift1Id);
  });

  it('rechaza el solape en la misma sede (GiST) y acepta turnos contiguos', async () => {
    const overlap = await openShift(owner1.token, e1.id, {
      date: day,
      startTime: '11:00',
      endTime: '12:00',
      responsibleUserId: staff2.userId,
    }).expect(409);
    expect(overlap.body.code).toBe('SHIFT_OVERLAP');

    const contiguous = await openShift(owner1.token, e1.id, {
      date: day,
      startTime: '14:00',
      endTime: '18:00',
      responsibleUserId: staff1.userId,
    }).expect(201);
    expect((contiguous.body as ShiftBody).status).toBe('open');
  });

  it('rechaza el mismo responsable solapado en otra sede', async () => {
    const crossTenant = await openShift(owner2.token, e2.id, {
      date: day,
      startTime: '10:00',
      endTime: '12:00',
      responsibleUserId: staff1.userId,
    }).expect(409);
    expect(crossTenant.body.code).toBe('SHIFT_OVERLAP');
  });

  it('exige un responsable que sea miembro activo de la sede', async () => {
    const foreign = await openShift(owner2.token, e2.id, {
      date: day,
      startTime: '12:00',
      endTime: '13:00',
      responsibleUserId: playerA.userId,
    }).expect(404);
    expect(foreign.body.code).toBe('SHIFT_RESPONSIBLE_NOT_FOUND');
  });

  it('el Administrador de sede no puede abrir turnos, pero sí leerlos', async () => {
    const denied = await openShift(staff1.token, e1.id, {
      date: day,
      startTime: '08:00',
      endTime: '09:00',
      responsibleUserId: staff1.userId,
    }).expect(403);
    expect(denied.body.code).toBe('PERMISSION_DENIED');

    const readable = await listShifts(staff1.token, e1.id, day, day).expect(200);
    expect(Array.isArray(readable.body)).toBe(true);
  });

  it('la reserva dentro del turno hereda el responsable vía trigger', async () => {
    const slot = slotAt(day, 10);
    const created = await createOwnBooking(playerB.token, s1, slot).expect(201);
    coveredBookingId = created.body.id as string;

    const stored = await prisma.booking.findUnique({
      where: { id: coveredBookingId },
      select: { responsibleAdminId: true },
    });
    expect(stored?.responsibleAdminId).toBe(staff1.userId);

    // Fuera de todo turno abierto la foto queda nula.
    const outsideSlot = slotAt(localDate(9), 16);
    const outside = await createOwnBooking(playerB.token, s2, outsideSlot).expect(
      201,
    );
    const outsideStored = await prisma.booking.findUnique({
      where: { id: outside.body.id as string },
      select: { responsibleAdminId: true },
    });
    expect(outsideStored?.responsibleAdminId).toBeNull();
  });

  // La venta de las 10:00 aumentó la versión inicial de este turno.
  function closeAfterSale(token: string, body: Record<string, unknown> = {}) {
    return closeShift(token, e1.id, shift1Id, { openingVersion: 2, ...body });
  }

  function withdraw(token: string, venue: string, key: string, amountMinor = 500) {
    const req = request(server())
      .post(`/api/v1/establishments/${venue}/shifts/${shift1Id}/withdrawals`)
      .send({ openingVersion: 2, amountMinor, withdrawnByName: 'Caja' });
    if (key) req.set('Idempotency-Key', key);
    return bearer(req, token);
  }

  let withdrawalId: string;

  it('impide al personal cerrar un turno ajeno usando cualquiera de las dos sedes', async () => {
    const opened = await openShift(owner2.token, e2.id, {
      date: localDate(2), startTime: '16:00', endTime: '17:00', responsibleUserId: staff1.userId,
    }).expect(201);
    const id = opened.body.id as string;
    const totals = { withdrawalsTotalMinor: '0', cashSalesMinor: '0' };
    const wrongShift = await closeShift(staff2.token, e1.id, id, totals).expect(404);
    expect(wrongShift.body.code).toBe('SHIFT_NOT_FOUND');
    await closeShift(staff2.token, e2.id, id, totals).expect(403);
    expect(await prisma.shift.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: 'open', cashCountId: null,
    });
    expect(await prisma.shiftClose.count({ where: { shiftId: id } })).toBe(0);
    await closeShift(owner2.token, e2.id, id, totals).expect(200);
  });

  it('rechaza el turno de otra sede y el acceso a una sede ajena sin registrar retiros', async () => {
    const wrongShift = await withdraw(owner2.token, e2.id, 'turno-ajeno').expect(404);
    expect(wrongShift.body.code).toBe('SHIFT_NOT_FOUND');
    await withdraw(owner2.token, e1.id, 'sede-ajena').expect(403);
    expect(await prisma.shiftWithdrawal.count({ where: { shiftId: shift1Id } })).toBe(0);
  });

  it('el permiso de cierre del personal no autoriza retiros', async () => {
    const result = await withdraw(staff1.token, e1.id, 'retiro-personal').expect(403);
    expect(result.body.code).toBe('SHIFT_WITHDRAWAL_FORBIDDEN');
    expect(await prisma.shiftWithdrawal.count({ where: { shiftId: shift1Id } })).toBe(0);
  });

  it('deduplica retiros concurrentes y rechaza claves ausentes o reutilizadas con otro importe', async () => {
    await withdraw(owner1.token, e1.id, '').expect(400);
    const [first, retry] = await Promise.all([
      withdraw(owner1.token, e1.id, 'retiro-1').expect(201),
      withdraw(owner1.token, e1.id, 'retiro-1').expect(201),
    ]);
    withdrawalId = first.body.id as string;
    expect(retry.body).toEqual(first.body);
    const conflict = await withdraw(owner1.token, e1.id, 'retiro-1', 501).expect(409);
    expect(conflict.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await prisma.shiftWithdrawal.count({ where: { shiftId: shift1Id } })).toBe(1);
  });

  it('impide que el personal incorpore ajustes al cierre', async () => {
    const result = await closeAfterSale(staff1.token, {
      adjustments: [{ paymentMethod: 'cash', amountMinor: 100, reason: 'Sobrante' }],
    }).expect(403);
    expect(result.body.code).toBe('SHIFT_ADJUSTMENTS_FORBIDDEN');
    expect(await prisma.shiftClose.count({ where: { shiftId: shift1Id } })).toBe(0);
  });

  it('rechaza el conteo anterior a un retiro o a un cambio en ventas', async () => {
    for (const stale of [{ withdrawalsTotalMinor: '0' }, { cashSalesMinor: '0' }]) {
      const result = await closeAfterSale(owner1.token, stale).expect(409);
      expect(result.body.code).toBe('SHIFT_CASH_CHANGED');
    }
    expect(await prisma.shiftClose.count({ where: { shiftId: shift1Id } })).toBe(0);
  });

  it('exige una verificación independiente aunque el responsable declare el saldo esperado', async () => {
    const other = await closeAfterSale(staff2.token, { countedCashMinor: 24500 }).expect(403);
    expect(other.body.code).toBe('SHIFT_NOT_RESPONSIBLE');
    const draft = await closeAfterSale(staff1.token, { countedCashMinor: 24500 }).expect(202);
    cashCountId = draft.body.pendingCashCountId as string;
    expect(cashCountId).toBeTruthy();
    const same = await reassignShift(owner1.token, e1.id, shift1Id, staff1.userId, 2).expect(409);
    expect(same.body.code).toBe('SHIFT_RESPONSIBLE_UNCHANGED');
    expect(await prisma.shift.findUniqueOrThrow({ where: { id: shift1Id } })).toMatchObject({
      cashCountId, declaredCashMinor: 24500n, responsibleUserId: staff1.userId,
    });
    expect(await prisma.shiftResponsibleChange.count({ where: { shiftId: shift1Id } })).toBe(0);
    expect(draft.body).toMatchObject({ status: 'open', closes: [] });
    expect(draft.body).not.toHaveProperty('declaredCashMinor');
    const stale = await closeAfterSale(owner1.token).expect(409);
    expect(stale.body.code).toBe('SHIFT_COUNT_CHANGED');
    expect(await prisma.shiftClose.count({ where: { shiftId: shift1Id } })).toBe(0);
    expect(await prisma.shift.findUnique({ where: { id: shift1Id } })).toMatchObject({ status: 'open' });
  });

  it('cierra el turno y congela la foto con totales y método original', async () => {
    const [attempt, withdrawal] = await Promise.all([
      closeAfterSale(owner1.token, { cashCountId, countedCashMinor: 24500 }),
      withdraw(owner1.token, e1.id, 'retiro-2', 1000),
    ]);
    expect([201, 409]).toContain(withdrawal.status);
    if (withdrawal.status === 409) expect(withdrawal.body.code).toBe('SHIFT_NOT_OPEN');
    let response = attempt;
    if (withdrawal.status === 201) {
      expect(attempt.status).toBe(409);
      expect(attempt.body.code).toBe('SHIFT_COUNT_CHANGED');
      response = await closeAfterSale(owner1.token, {
        withdrawalsTotalMinor: '1500', countedCashMinor: 23500,
      }).expect(200);
    }
    expect(response.status).toBe(200);
    expect(response.body.closes[0]).toMatchObject({
      withdrawalsTotalMinor: withdrawal.status === 201 ? '1500' : '500',
      expectedCashMinor: withdrawal.status === 201 ? '23500' : '24500',
    });
    const body = response.body as ShiftBody;

    expect(body.status).toBe('closed');
    expect(body.closedByUserId).toBe(owner1.userId);
    expect(body.closes[0]).toMatchObject(withdrawal.status === 201
      ? { cashCountId: null, declaredCashMinor: null }
      : { cashCountId, declaredCashMinor: '24500' });
    expect(body.closes).toHaveLength(1);

    firstCloseId = response.body.closes[0].id as string;
    const snapshot = body.closes[0];
    expect(snapshot).toMatchObject({
      responsibleUserId: staff1.userId,
      bookingsCount: 1,
      noShowCount: 0,
      cancelledCount: 0,
      totalMinor: '25000',
      adjustmentsTotalMinor: '0',
      currency: 'COP',
      paymentTotals: [
        { paymentMethod: 'cash', bookingsCount: 1, totalMinor: '25000' },
      ],
      adjustments: [],
      reopenedAt: null,
    });

    const retry = await withdraw(owner1.token, e1.id, 'retiro-1').expect(201);
    expect(retry.body.id).toBe(withdrawalId);
    const again = await closeAfterSale(owner1.token).expect(409);
    expect(again.body.code).toBe('SHIFT_ALREADY_CLOSED');
  });

  it('reabrir conserva la foto anterior y el siguiente cierre inserta otra', async () => {
    await reopenShift(owner1.token, e1.id, shift1Id).expect(400);
    const selected = { closeId: firstCloseId.toUpperCase() };
    const reopened = await reopenShift(owner1.token, e1.id, shift1Id, selected).expect(200);
    expect((reopened.body as ShiftBody).status).toBe('open');
    expect(
      (reopened.body as ShiftBody).closes[0].reopenedByUserId,
    ).toBe(owner1.userId);

    expect(reopened.body.openingVersion).toBe(3);
    const late = await withdraw(owner1.token, e1.id, 'retiro-tardio').expect(409);
    expect(late.body.code).toBe('SHIFT_OPENING_CHANGED');
    const retry = await withdraw(owner1.token, e1.id, 'retiro-1').expect(201);
    expect(retry.body).toMatchObject({ id: withdrawalId, openingVersion: 2 });
    const stale = await closeAfterSale(owner1.token).expect(409);
    expect(stale.body.code).toBe('SHIFT_OPENING_CHANGED');
    const closedAgain = await closeAfterSale(owner1.token, {
      openingVersion: reopened.body.openingVersion,
      withdrawalsTotalMinor: reopened.body.withdrawalsTotalMinor,
    }).expect(200);
    const body = closedAgain.body as ShiftBody;
    expect(body.closes).toHaveLength(2);
    expect(body.closes[0].reopenedAt).toBeNull();
    expect(body.closes[1].reopenedAt).not.toBeNull();

    const staleReopen = await reopenShift(owner1.token, e1.id, shift1Id, selected).expect(409);
    expect(staleReopen.body.code).toBe('SHIFT_CLOSE_CHANGED');
    const again = await reopenShift(owner1.token, e1.id, shift1Id, {
      closeId: closedAgain.body.closes[0].id,
    });
    expect(again.status).toBe(200);
  });

  it('reasigna el responsable con auditoría y lo congela en el cierre', async () => {
    const late = await reassignShift(owner1.token, e1.id, shift1Id, staff2.userId, 3).expect(409);
    expect(late.body.code).toBe('SHIFT_OPENING_CHANGED');
    const reassigned = await reassignShift(
      owner1.token,
      e1.id,
      shift1Id,
      staff2.userId,
      4,
    ).expect(200);
    expect((reassigned.body as ShiftBody).responsibleUserId).toBe(staff2.userId);

    const audit = await prisma.shiftResponsibleChange.findMany({
      where: { shiftId: shift1Id, establishmentId: e1.id },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      previousUserId: staff1.userId,
      newUserId: staff2.userId,
      changedByUserId: owner1.userId,
    });

    const closed = await closeAfterSale(owner1.token, {
      openingVersion: reassigned.body.openingVersion,
      withdrawalsTotalMinor: reassigned.body.withdrawalsTotalMinor,
    }).expect(200);
    const body = closed.body as ShiftBody;
    expect(body.responsibleUserId).toBe(staff2.userId);
    expect(body.closes[0].responsibleUserId).toBe(staff2.userId);
  });

  it('rechaza cubrir de nuevo un intervalo que ya tiene turno cerrado', async () => {
    // El turno 10:00-14:00 ya está cerrado. Abrir otro sobre la misma franja
    // haría que el cierre diario sumara dos fotos de las mismas reservas.
    const repeated = await openShift(owner1.token, e1.id, {
      date: day,
      startTime: '10:00',
      endTime: '14:00',
      responsibleUserId: staff2.userId,
    }).expect(409);
    expect(repeated.body.code).toBe('SHIFT_OVERLAP');

    // La adyacencia sigue permitida: 08:00-10:00 termina donde el turno
    // cerrado empieza.
    const adjacent = await openShift(owner1.token, e1.id, {
      date: day,
      startTime: '08:00',
      endTime: '10:00',
      responsibleUserId: staff2.userId,
    }).expect(201);
    const adjacentId = (adjacent.body as ShiftBody).id;
    expect((adjacent.body as ShiftBody).status).toBe('open');

    // Se retira la prueba para no alterar el agregado que espera el cierre.
    await prisma.shift.delete({ where: { id: adjacentId } });
  });

  it('el cierre diario bloquea con turnos abiertos y el override del Dueño avisa solo al Dueño', async () => {
    const blocked = await closeDay(staff1.token, e1.id, day).expect(409);
    expect(blocked.body.code).toBe('DAY_HAS_OPEN_SHIFTS');

    const notOwner = await closeDay(staff1.token, e1.id, day, true).expect(403);
    expect(notOwner.body.code).toBe('SHIFT_OVERRIDE_FORBIDDEN');

    const closed = await closeDay(owner1.token, e1.id, day, true).expect(201);
    const dayCloseId = closed.body.id as string;

    expect(closed.body).toMatchObject({
      date: day,
      establishmentId: e1.id,
      shiftsCount: 1,
      shiftsTotalMinor: '25000',
      shiftAdjustmentsMinor: '0',
      openShiftsCount: 1,
    });

    // Evento `cierre.dia_cerrado`: solo al Dueño, con enlace y snapshot.
    const notices = await prisma.establishmentNotice.findMany({
      where: { establishmentId: e1.id, dedupeKey: `day_close:${dayCloseId}` },
    });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      kind: 'day_closed',
      recipientUserId: owner1.userId,
      recipientRole: 'owner',
      url: `/establecimientos/${e1.id}/cierres/${day}`,
    });
    expect(
      (notices[0].payload as { event: string }).event,
    ).toBe('cierre.dia_cerrado');

    const pushes = await prisma.notificationPush.findMany({
      where: {
        establishmentId: e1.id,
        kind: NotificationPushKind.day_closed,
      },
    });
    expect(pushes.map((push) => push.recipientUserId)).toEqual([owner1.userId]);
    expect(pushes[0].dedupeKey).toBe(`day_close:${dayCloseId}:${owner1.userId}`);

    // Recalcular el día reabierto no vuelve a emitir el evento.
    await bearer(
      request(server()).post(
        `/api/v1/establishments/${e1.id}/day-closes/${day}/reopen`,
      ),
      owner1.token,
    ).expect(200);

    const recomputed = await closeDay(owner1.token, e1.id, day, true).expect(200);
    expect(recomputed.body.id).toBe(dayCloseId);

    const after = await prisma.establishmentNotice.count({
      where: { establishmentId: e1.id, dedupeKey: `day_close:${dayCloseId}` },
    });
    expect(after).toBe(1);
  });

  it('un push duplicado en la misma transacción no la aborta', async () => {
    const outbox = app.get(NotificationOutboxService);
    const dedupeKey = `e2e-dedupe-${Date.now()}`;
    const input = {
      establishmentId: e1.id,
      kind: NotificationPushKind.day_closed,
      dedupeKey,
      recipientUserId: owner1.userId,
      message: {
        title: 'Cierre',
        body: 'Cierre',
        data: { event: 'cierre.dia_cerrado' },
      },
    };

    await prisma.$transaction(async (tx) => {
      await outbox.enqueue(tx, input);
      // El duplicado se resuelve con ON CONFLICT DO NOTHING: si la sentencia
      // fallara, PostgreSQL dejaría la transacción en aborto (25P02) y estas
      // dos sentencias ya no podrían ejecutarse ni llegar al commit.
      await outbox.enqueue(tx, input);
      await tx.notificationPush.count({ where: { dedupeKey } });
    });

    const pushes = await prisma.notificationPush.findMany({
      where: { dedupeKey },
    });
    expect(pushes).toHaveLength(1);
  });

  it('programa recordatorios solo al cliente, omite los pasados y los no vigentes', async () => {
    const now = new Date();
    const startsAt = new Date(now.getTime() + 2.5 * 60 * 60_000);
    const bookingId = await insertBooking(e1.id, {
      spaceId: s1,
      playerId: playerA.userId,
      createdByUserId: owner1.userId,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 60 * 60_000),
      publicCode: `SHIFT-REM-${Date.now()}`,
    });

    // -3 h ya pasó: solo quedan -1 h y el inicio.
    const scheduled = await reminders.scheduleForBooking(bookingId, now);
    expect(scheduled.kinds.sort()).toEqual(['h1', 'start']);

    const rows = await prisma.bookingReminder.findMany({
      where: { bookingId },
      orderBy: { scheduledAt: 'asc' },
    });
    expect(rows.map((row) => row.kind).sort()).toEqual(['h1', 'start']);
    expect(rows.every((row) => row.playerId === playerA.userId)).toBe(true);
    expect(rows.every((row) => row.status === BookingReminderStatus.pending)).toBe(
      true,
    );

    // El despacho del recordatorio de -1 h encola push solo para el cliente.
    const dispatchAt = new Date(startsAt.getTime() - 60 * 60_000);
    const summary = await reminders.dispatchDue(dispatchAt);
    expect(summary.sent).toBeGreaterThanOrEqual(1);

    const pushes = await prisma.notificationPush.findMany({
      where: {
        establishmentId: e1.id,
        kind: NotificationPushKind.booking_reminder,
      },
    });
    expect(pushes.length).toBeGreaterThanOrEqual(1);
    expect(
      pushes.every((push) => push.recipientUserId === playerA.userId),
    ).toBe(true);
    expect(
      pushes.some((push) =>
        push.dedupeKey.startsWith(
          `booking_reminder:${rows.find((row) => row.kind === 'h1')?.id}`,
        ),
      ),
    ).toBe(true);

    const h1 = await prisma.bookingReminder.findFirst({
      where: { bookingId, kind: 'h1' },
      select: { status: true, sentAt: true },
    });
    expect(h1?.status).toBe(BookingReminderStatus.sent);
    expect(h1?.sentAt).not.toBeNull();

    // Una reserva cancelada no admite recordatorios y los pendientes se omiten.
    const cancelledId = await insertBooking(e1.id, {
      spaceId: s2,
      playerId: playerA.userId,
      createdByUserId: owner1.userId,
      startsAt: new Date(now.getTime() + 4 * 60 * 60_000),
      endsAt: new Date(now.getTime() + 5 * 60 * 60_000),
      publicCode: `SHIFT-REM-CANCEL-${Date.now()}`,
    });
    const cancelledSchedule = await reminders.scheduleForBooking(cancelledId, now);
    expect(cancelledSchedule.scheduled).toBeGreaterThan(0);

    await prisma.booking.update({
      where: { id: cancelledId },
      data: { status: BookingStatus.cancelled },
    });

    const skipped = await prisma.bookingReminder.findFirst({
      where: { bookingId: cancelledId, kind: 'h1' },
      select: { scheduledAt: true },
    });
    await reminders.dispatchDue(
      new Date((skipped?.scheduledAt ?? now).getTime() + 1_000),
    );

    const afterCancel = await prisma.bookingReminder.findMany({
      where: { bookingId: cancelledId, kind: 'h1' },
      select: { status: true, failureReason: true },
    });
    expect(afterCancel).toEqual([
      { status: BookingReminderStatus.skipped, failureReason: 'BOOKING_CANCELLED' },
    ]);

    const cancelledPushes = await prisma.notificationPush.count({
      where: {
        kind: NotificationPushKind.booking_reminder,
        dedupeKey: { contains: cancelledId },
      },
    });
    expect(cancelledPushes).toBe(0);

    // Una reserva que ya empezó no programa recordatorios.
    const pastId = await insertBooking(e1.id, {
      spaceId: s2,
      playerId: playerA.userId,
      createdByUserId: owner1.userId,
      startsAt: new Date(now.getTime() - 6 * 60 * 60_000),
      endsAt: new Date(now.getTime() - 5 * 60 * 60_000),
      publicCode: `SHIFT-REM-PAST-${Date.now()}`,
    });
    const past = await reminders.scheduleForBooking(pastId, now);
    expect(past).toEqual({ scheduled: 0, kinds: [] });
  });

  it('revalida la reserva al despachar: una cancelación en curso gana', async () => {
    const now = new Date();
    const startsAt = new Date(now.getTime() + 90 * 60_000);
    const bookingId = await insertBooking(e1.id, {
      spaceId: s2,
      playerId: playerA.userId,
      createdByUserId: owner1.userId,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 60 * 60_000),
      publicCode: `SHIFT-REM-RACE-${Date.now()}`,
    });

    const reminder = await prisma.bookingReminder.create({
      data: {
        establishmentId: e1.id,
        bookingId,
        playerId: playerA.userId,
        kind: 'h1',
        scheduledAt: now,
      },
      select: { id: true },
    });

    // Cancelación que ya tomó el lock de la fila y aún no ha confirmado: el
    // despacho debe esperar (`FOR SHARE`) y, al ver el estado nuevo, no enviar.
    let updated: () => void = () => undefined;
    const cancelApplied = new Promise<void>((resolve) => {
      updated = resolve;
    });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const cancellation = prisma.$transaction(async (tx) => {
      await tx.booking.update({
        where: { id: bookingId },
        data: { status: BookingStatus.cancelled },
      });
      updated();
      await gate;
    });

    await cancelApplied;

    let settled = false;
    const dispatch = reminders.dispatchDue(now).then((summary) => {
      settled = true;
      return summary;
    });

    await new Promise((resolve) => setTimeout(resolve, 750));
    // Sin el lock del despacho, la lectura vería el estado anterior y el push
    // saldría para una reserva cancelada.
    expect(settled).toBe(false);

    release();
    await cancellation;
    const summary = await dispatch;

    expect(summary.skipped).toBeGreaterThanOrEqual(1);

    const stored = await prisma.bookingReminder.findUniqueOrThrow({
      where: { id: reminder.id },
      select: { status: true, failureReason: true },
    });
    expect(stored).toEqual({
      status: BookingReminderStatus.skipped,
      failureReason: 'BOOKING_CANCELLED',
    });

    const pushes = await prisma.notificationPush.count({
      where: { dedupeKey: `booking_reminder:${reminder.id}` },
    });
    expect(pushes).toBe(0);
  });

  it('revalida el push del recordatorio: una cancelación posterior al encolado no se entrega', async () => {
    const now = new Date();
    // Un horario lejano evita el constraint de solape con las reservas que ya
    // crearon los demás casos de la suite.
    const startsAt = new Date(now.getTime() + 5 * 24 * 60 * 60_000);
    const bookingId = await insertBooking(e1.id, {
      spaceId: s1,
      playerId: playerA.userId,
      createdByUserId: owner1.userId,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 60 * 60_000),
      publicCode: `SHIFT-REM-PUSH-${Date.now()}`,
    });
    const reminder = await prisma.bookingReminder.create({
      data: {
        establishmentId: e1.id,
        bookingId,
        playerId: playerA.userId,
        kind: 'h1',
        scheduledAt: now,
      },
      select: { id: true },
    });

    // Con dispositivo activo el push queda `pending`, no `skipped_no_device`.
    await prisma.notificationDevice.create({
      data: {
        userId: playerA.userId,
        token: `e2e-reminder-push-${randomUUID()}`,
        platform: 'android',
        lastSeenAt: now,
      },
    });

    const outbox = app.get(NotificationOutboxService);
    await outbox.enqueue(prisma, {
      establishmentId: e1.id,
      kind: NotificationPushKind.booking_reminder,
      dedupeKey: `booking_reminder:${reminder.id}`,
      recipientUserId: playerA.userId,
      message: {
        title: 'Recordatorio',
        body: 'Tu reserva empieza pronto',
        data: { event: 'reserva.recordatorio' },
      },
    });

    // La reserva se cancela entre el encolado y la entrega (o en un reintento).
    await prisma.booking.update({
      where: { id: bookingId },
      data: { status: BookingStatus.cancelled },
    });

    const summary = await outbox.dispatchPending(now);

    expect(summary.skippedStale).toBeGreaterThanOrEqual(1);
    const push = await prisma.notificationPush.findUniqueOrThrow({
      where: { dedupeKey: `booking_reminder:${reminder.id}` },
      select: { status: true, sentAt: true, failureReason: true },
    });
    expect(push).toEqual({
      status: NotificationPushStatus.skipped_stale,
      sentAt: null,
      failureReason: 'BOOKING_CANCELLED',
    });
  });
});
