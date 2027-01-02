import { CerbosClient } from '@/common/authz/cerbos.client';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { BookingStatus, EstablishmentStatus, GroupScope, PaymentMethod, SpaceStatus } from '@prisma/client';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { AppConfigService } from '@/config/app-config.service';
import { AppLogger } from '@/common/logging/app-logger.service';
import {
  AUTHORIZATION_SERVICE,
  type AuthorizationService,
} from '@/common/authz/authorization.types';
import { buildE2eAuthzService } from './support/e2e-authz-double';
import { wallClockToUtc } from '@/common/time/zoned-time';
import {
  MailerService,
  type BookingEmailDetails,
} from '@/modules/auth/services/mailer.service';
import { BookingsExpiryService } from '@/modules/bookings/bookings-expiry.service';
import { computeBookingRequestHash } from '@/modules/bookings/booking-idempotency';
import { pgSqlState } from '@/modules/bookings/booking-errors';
import { PrismaService } from '@/prisma/prisma.service';
import { withE2eEstablishmentOnboarding } from './support/e2e-establishment-body';
import { buildE2eRegisterBody } from './support/e2e-register-body';

jest.setTimeout(90_000);

const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'frase-segura-2026';
const TIMEZONE = 'America/Bogota';
const MISSING_SPACE = '00000000-0000-4000-8000-000000000000';

interface TestUser {
  userId: string;
  email: string;
  token: string;
}

interface EstablishmentBody {
  id: string;
  name: string;
  slug: string;
  status: string;
}

interface BookingBody {
  id: string;
  publicCode: string;
  establishmentId: string;
  spaceId: string;
  playerId: string;
  createdByUserId: string;
  startsAt: string;
  endsAt: string;
  status: BookingStatus;
  paymentMethod: PaymentMethod;
  totalMinor: string;
  currency: string;
  expiresAt: string | null;
}

interface Slot {
  startsAt: string;
  endsAt: string;
}

interface AvailabilityBody {
  spaces: Array<{
    id: string;
    slots: Array<Slot & { priceMinor: string; currency: string }>;
  }>;
}

/**
 * Default-run PDP double. It mirrors the booking policy scopes so the suite
 * also exercises list filters without the external process; the Gate 2 run
 * uses the real Cerbos PDP with E2E_REAL_CERBOS=1.
 */
function scopedPdp(): AuthorizationService {
  return buildE2eAuthzService();
}

interface SentBookingEmail {
  kind: 'created' | 'cancelled';
  to: string;
  details: BookingEmailDetails;
}

/** Records booking emails so the suite can assert delivery without SMTP. */
const sentBookingEmails: SentBookingEmail[] = [];
let failNextBookingEmail = false;

const mailerDouble = {
  async sendVerificationEmail(): Promise<void> {},
  async sendPasswordResetEmail(): Promise<void> {},
  async sendBookingCreatedEmail(
    to: string,
    details: BookingEmailDetails,
  ): Promise<void> {
    if (failNextBookingEmail) {
      failNextBookingEmail = false;
      throw new Error('SMTP no disponible');
    }
    sentBookingEmails.push({ kind: 'created', to, details });
  },
  async sendBookingCancelledEmail(
    to: string,
    details: BookingEmailDetails,
  ): Promise<void> {
    sentBookingEmails.push({ kind: 'cancelled', to, details });
  },
};

async function waitForEmail(
  predicate: (email: SentBookingEmail) => boolean,
): Promise<SentBookingEmail> {
  const deadline = Date.now() + 5_000;

  for (;;) {
    const match = sentBookingEmails.find(predicate);
    if (match) return match;
    if (Date.now() > deadline) {
      throw new Error('Timeout esperando el correo de la reserva');
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Notifications are fire-and-forget: give them a bounded window. */
async function settleNotifications(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 300));
}

let app: INestApplication;
let prisma: PrismaService;
let ipCounter = 500;

function server() {
  return app.getHttpServer();
}

function nextIp(): string {
  ipCounter += 1;
  return `10.60.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

async function registerUser(label: string): Promise<TestUser> {
  const ip = nextIp();
  const email = `e2e-booking-${label}-${Date.now()}-${ipCounter}@example.com`;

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

  const loggedIn = await request(server())
    .post('/api/v1/auth/login')
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', nextIp())
    .send({ email, password: PASSWORD })
    .expect(200);

  return {
    userId: loggedIn.body.user.id as string,
    email,
    token: loggedIn.body.accessToken as string,
  };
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
    data: {
      userId,
      groupId: group.id,
      groupScope: GroupScope.global,
    },
  });
}

function bearer(requestBuilder: request.Test, token: string): request.Test {
  return requestBuilder
    .set('Authorization', `Bearer ${token}`)
    .set('Origin', ORIGIN);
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
  transferKey = 'llave-transferencia-e2e',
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
          transferKey,
          ownerUserId,
        }),
      ),
    adminToken,
  ).expect(201);

  return response.body as EstablishmentBody;
}

async function upgradeVenue(establishmentId: string): Promise<void> {
  await prisma.establishment.update({
    where: { id: establishmentId },
    data: { planId: 'premium' },
  });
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

function slotAtMinutes(date: string, startsAtMinutes: number, duration = 60): Slot {
  return {
    startsAt: wallClockToUtc(date, startsAtMinutes, TIMEZONE).instant.toISOString(),
    endsAt: wallClockToUtc(
      date,
      startsAtMinutes + duration,
      TIMEZONE,
    ).instant.toISOString(),
  };
}

function slotAt(date: string, hour: number): Slot {
  return slotAtMinutes(date, hour * 60);
}

function createOwnBooking(
  token: string,
  spaceId: string,
  slot: Slot,
  idempotencyKey?: string,
  paymentMethod: PaymentMethod = PaymentMethod.cash,
): request.Test {
  const builder = request(server())
    .post('/api/v1/bookings')
    .set('Authorization', `Bearer ${token}`)
    .set('Origin', ORIGIN)
    .send({ spaceId, paymentMethod, ...slot });

  if (idempotencyKey) {
    builder.set('Idempotency-Key', idempotencyKey);
  }

  return builder;
}

function createTenantBooking(
  token: string,
  establishmentId: string,
  spaceId: string,
  playerId: string,
  slot: Slot,
  paymentMethod: PaymentMethod = PaymentMethod.cash,
  idempotencyKey?: string,
): request.Test {
  const builder = request(server())
    .post(`/api/v1/establishments/${establishmentId}/bookings`)
    .set('Authorization', `Bearer ${token}`)
    .set('Origin', ORIGIN)
    .send({ spaceId, playerId, paymentMethod, ...slot });

  if (idempotencyKey) {
    builder.set('Idempotency-Key', idempotencyKey);
  }

  return builder;
}

async function publicAvailability(
  slug: string,
  date: string,
): Promise<AvailabilityBody> {
  const response = await request(server())
    .get(`/api/v1/public/establishments/${slug}/availability`)
    .query({ date })
    .expect(200);
  return response.body as AvailabilityBody;
}

function slotOf(
  availability: AvailabilityBody,
  spaceId: string,
  startsAt: string,
): (Slot & { priceMinor: string; currency: string }) | undefined {
  return availability.spaces
    .find((space) => space.id === spaceId)
    ?.slots.find((slot) => slot.startsAt === startsAt);
}

describe('Reservas: concurrencia, idempotencia y expiración (e2e)', () => {
  let admin: TestUser;
  let owner1: TestUser;
  let owner2: TestUser;
  let staff1: TestUser;
  let staff2: TestUser;
  let playerA: TestUser;
  let playerB: TestUser;
  let e1: EstablishmentBody;
  let e2: EstablishmentBody;
  let e3: EstablishmentBody;
  let e4: EstablishmentBody;
  let s1: string;
  let s2: string;
  let s3: string;
  let s4: string;
  let s5: string;
  let inactiveSpace: string;

  const day1 = localDate(1);
  const day2 = localDate(2);
  const day3 = localDate(3);
  const day4 = localDate(4);
  const day5 = localDate(5);
  const day6 = localDate(6);
  const pastDay = localDate(-1);

  beforeAll(async () => {
    const builder = Test.createTestingModule({ imports: [AppModule] });

    if (process.env.E2E_REAL_CERBOS !== '1') {
      builder
        .overrideProvider(AUTHORIZATION_SERVICE)
        .useValue(scopedPdp());
    }

    // Local Docker/Windows can exceed the production 200 ms under 20-way load.
    // This opt-in changes only the test client's timeout, never permissions.
    if (process.env.E2E_REAL_CERBOS === '1' && process.env.E2E_CERBOS_TIMEOUT_MS) {
      const timeoutMs = Number(process.env.E2E_CERBOS_TIMEOUT_MS);
      if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 10_000) {
        throw new Error('E2E_CERBOS_TIMEOUT_MS must be an integer in 1..10000');
      }
      builder.overrideProvider(CerbosClient).useValue(new CerbosClient({ timeoutMs }));
    }

    // Booking emails are asserted through a recording double; no SMTP needed.
    builder.overrideProvider(MailerService).useValue(mailerDouble);
    sentBookingEmails.length = 0;
    failNextBookingEmail = false;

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
    staff2 = await registerUser('staff2');
    playerA = await registerUser('playerA');
    playerB = await registerUser('playerB');

    e1 = await createEstablishment(
      admin.token,
      'E2E Booking Norte',
      `e2e-booking-norte-${Date.now()}`,
      owner1.userId,
    );
    await upgradeVenue(e1.id);
    e2 = await createEstablishment(
      admin.token,
      'E2E Booking Sur',
      `e2e-booking-sur-${Date.now()}`,
      owner2.userId,
    );
    await upgradeVenue(e2.id);
    e3 = await createEstablishment(
      admin.token,
      'E2E Booking Estado',
      `e2e-booking-estado-${Date.now()}`,
      owner1.userId,
    );
    await upgradeVenue(e3.id);
    // Sin Administrador y con notifyOwnerOnBooking apagado: el aviso debe
    // quedar como fallo reintentable y no viajar a otra sede.
    e4 = await createEstablishment(
      admin.token,
      'E2E Booking Sin Staff',
      `e2e-booking-sin-staff-${Date.now()}`,
      owner1.userId,
    );
    await upgradeVenue(e4.id);

    await addStaff(owner1.token, e1.id, staff1.userId);
    await addStaff(owner2.token, e2.id, staff2.userId);

    // E1 notifica también al Dueño; E2 arranca con la opción apagada para
    // probar que el Dueño no queda en destinatarios.
    await bearer(
      request(server())
        .patch(`/api/v1/establishments/${e1.id}`)
        .send({ notifyOwnerOnBooking: true }),
      owner1.token,
    ).expect(200);

    s1 = await createSpace(e1.id, `s1-${Date.now()}`, 'Cancha 1');
    s2 = await createSpace(e2.id, `s2-${Date.now()}`, 'Cancha Sur');
    s3 = await createSpace(e1.id, `s3-${Date.now()}`, 'Cancha 3');
    s4 = await createSpace(e3.id, `s4-${Date.now()}`, 'Cancha Estado');
    s5 = await createSpace(e4.id, `s5-${Date.now()}`, 'Cancha Sin Staff');

    const inactive = await prisma.space.create({
      data: {
        establishmentId: e1.id,
        name: 'Cancha inactiva',
        slug: `s4-${Date.now()}`,
        status: SpaceStatus.inactive,
      },
      select: { id: true },
    });
    inactiveSpace = inactive.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('un jugador crea una reserva propia con precio y divisa del servidor', async () => {
    const slot = slotAt(day1, 9);
    const response = await createOwnBooking(playerA.token, s1, slot).expect(201);

    expect(response.body).toEqual(
      expect.objectContaining({
        id: expect.any(String),
        publicCode: expect.stringMatching(/^BK[0-9A-F]{20}$/),
        establishmentId: e1.id,
        spaceId: s1,
        playerId: playerA.userId,
        createdByUserId: playerA.userId,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        status: BookingStatus.confirmed,
        paymentMethod: PaymentMethod.cash,
        totalMinor: '25000',
        currency: 'COP',
        expiresAt: null,
      }),
    );

    const row = await prisma.booking.findUnique({
      where: { id: response.body.id as string },
    });
    expect(row?.totalMinor).toBe(25_000n);
    expect(row?.paymentMethod).toBe(PaymentMethod.cash);
    expect(row?.requestHash).toBeNull();
  });

  it('exige un método de pago: sin campo o con valor desconocido responde 400', async () => {
    const before = await prisma.booking.count({ where: { spaceId: s3 } });
    const slot = slotAt(day6, 9);

    const missingOwn = await bearer(
      request(server()).post('/api/v1/bookings').send({ spaceId: s3, ...slot }),
      playerA.token,
    ).expect(400);
    expect(missingOwn.body.code).toBe('VALIDATION_ERROR');
    expect(missingOwn.body.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'paymentMethod' }),
      ]),
    );

    const invalidOwn = await bearer(
      request(server())
        .post('/api/v1/bookings')
        .send({ spaceId: s3, paymentMethod: 'bitcoin', ...slot }),
      playerA.token,
    ).expect(400);
    expect(invalidOwn.body.code).toBe('VALIDATION_ERROR');
    expect(invalidOwn.body.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'paymentMethod' }),
      ]),
    );

    // The tenant DTO inherits the field, so leaving it out must fail here too.
    const missingTenant = await bearer(
      request(server())
        .post(`/api/v1/establishments/${e1.id}/bookings`)
        .send({ spaceId: s3, playerId: playerB.userId, ...slot }),
      staff1.token,
    ).expect(400);
    expect(missingTenant.body.code).toBe('VALIDATION_ERROR');
    expect(missingTenant.body.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'paymentMethod' }),
      ]),
    );

    expect(await prisma.booking.count({ where: { spaceId: s3 } })).toBe(before);
  });

  it('persiste y devuelve cada método de pago permitido', async () => {
    const cases: Array<{ method: PaymentMethod; slot: Slot }> = [
      { method: PaymentMethod.cash, slot: slotAt(day6, 10) },
      { method: PaymentMethod.transfer, slot: slotAt(day6, 11) },
      { method: PaymentMethod.card, slot: slotAt(day6, 12) },
    ];

    for (const { method, slot } of cases) {
      const created = await createOwnBooking(
        playerA.token,
        s3,
        slot,
        undefined,
        method,
      ).expect(201);
      expect(created.body.paymentMethod).toBe(method);

      const stored = await prisma.booking.findUniqueOrThrow({
        where: { id: created.body.id as string },
        select: { paymentMethod: true },
      });
      expect(stored.paymentMethod).toBe(method);

      const detail = await bearer(
        request(server()).get(
          `/api/v1/me/bookings/${created.body.id as string}`,
        ),
        playerA.token,
      ).expect(200);
      expect(detail.body.paymentMethod).toBe(method);
    }
  });

  it('la idempotencia incluye el método: replay igual es 200 y otro método es 409', async () => {
    const ownSlot = slotAt(day6, 13);
    const ownKey = `K-PAY-${Date.now()}`;

    const first = await createOwnBooking(
      playerA.token,
      s3,
      ownSlot,
      ownKey,
      PaymentMethod.cash,
    ).expect(201);

    const replay = await createOwnBooking(
      playerA.token,
      s3,
      ownSlot,
      ownKey,
      PaymentMethod.cash,
    ).expect(200);
    expect(replay.headers['idempotent-replay']).toBe('true');
    expect(replay.body.id).toBe(first.body.id);
    expect(replay.body.paymentMethod).toBe(PaymentMethod.cash);

    const reused = await createOwnBooking(
      playerA.token,
      s3,
      ownSlot,
      ownKey,
      PaymentMethod.transfer,
    ).expect(409);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const rows = await prisma.booking.findMany({
      where: { createdByUserId: playerA.userId, idempotencyKey: ownKey },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].paymentMethod).toBe(PaymentMethod.cash);

    // Same contract on the tenant route.
    const tenantSlot = slotAt(day6, 14);
    const tenantKey = `K-PAY-T-${Date.now()}`;

    const tenantFirst = await createTenantBooking(
      staff1.token,
      e1.id,
      s3,
      playerB.userId,
      tenantSlot,
      PaymentMethod.card,
      tenantKey,
    ).expect(201);
    expect(tenantFirst.body.paymentMethod).toBe(PaymentMethod.card);

    const tenantReused = await createTenantBooking(
      staff1.token,
      e1.id,
      s3,
      playerB.userId,
      tenantSlot,
      PaymentMethod.cash,
      tenantKey,
    ).expect(409);
    expect(tenantReused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');

    expect(
      await prisma.booking.count({
        where: { createdByUserId: staff1.userId, idempotencyKey: tenantKey },
      }),
    ).toBe(1);
  });

  it('rechaza slots no generados, espacios inexistentes/inactivos y campos de precio', async () => {
    const invalidSlot = await createOwnBooking(
      playerA.token,
      s1,
      slotAtMinutes(day1, 9 * 60 + 30),
    ).expect(400);
    expect(invalidSlot.body.code).toBe('VALIDATION_ERROR');

    const missing = await createOwnBooking(playerA.token, MISSING_SPACE, slotAt(day1, 10)).expect(404);
    expect(missing.body.code).toBe('SPACE_NOT_FOUND');

    const inactive = await createOwnBooking(playerA.token, inactiveSpace, slotAt(day1, 10)).expect(404);
    expect(inactive.body.code).toBe('SPACE_NOT_FOUND');

    const forgedPrice = await bearer(
      request(server())
        .post('/api/v1/bookings')
        .send({
          spaceId: s1,
          paymentMethod: PaymentMethod.cash,
          ...slotAt(day1, 10),
          totalMinor: '1',
        }),
      playerA.token,
    ).expect(400);
    expect(forgedPrice.body.code).toBe('VALIDATION_ERROR');
  });

  it('F-01: rechaza reservas pasadas propias y tenant con 400 VALIDATION_ERROR', async () => {
    const own = await createOwnBooking(
      playerA.token,
      s1,
      slotAt(pastDay, 10),
    ).expect(400);
    expect(own.body.code).toBe('VALIDATION_ERROR');
    expect(own.body.details).toEqual([
      { field: 'startsAt', constraints: ['isFuture'] },
    ]);

    const tenant = await createTenantBooking(
      staff1.token,
      e1.id,
      s1,
      playerB.userId,
      slotAt(pastDay, 11),
    ).expect(400);
    expect(tenant.body.code).toBe('VALIDATION_ERROR');
    expect(tenant.body.details).toEqual([
      { field: 'startsAt', constraints: ['isFuture'] },
    ]);

    expect(
      await prisma.booking.count({
        where: {
          spaceId: s1,
          startsAt: {
            gte: new Date(slotAt(pastDay, 0).startsAt),
            lt: new Date(slotAt(pastDay, 23).endsAt),
          },
        },
      }),
    ).toBe(0);
  });

  it('F-02: rechaza reservas propias y tenant en sedes pending/suspended', async () => {
    // Baseline: the same establishment accepts a booking while active.
    const activeBooking = await createOwnBooking(
      playerA.token,
      s4,
      slotAt(day3, 15),
    ).expect(201);
    expect(activeBooking.body.establishmentId).toBe(e3.id);

    await prisma.establishment.update({
      where: { id: e3.id },
      data: { status: EstablishmentStatus.suspended },
    });

    const ownSuspended = await createOwnBooking(
      playerA.token,
      s4,
      slotAt(day3, 16),
    ).expect(404);
    expect(ownSuspended.body.code).toBe('ESTABLISHMENT_NOT_FOUND');

    const tenantSuspended = await createTenantBooking(
      owner1.token,
      e3.id,
      s4,
      playerB.userId,
      slotAt(day3, 17),
    ).expect(404);
    expect(tenantSuspended.body.code).toBe('ESTABLISHMENT_NOT_FOUND');

    await prisma.establishment.update({
      where: { id: e3.id },
      data: { status: EstablishmentStatus.pending },
    });

    const ownPending = await createOwnBooking(
      playerA.token,
      s4,
      slotAt(day3, 18),
    ).expect(404);
    expect(ownPending.body.code).toBe('ESTABLISHMENT_NOT_FOUND');

    // Only the baseline booking exists: the rejected attempts never inserted.
    expect(
      await prisma.booking.count({ where: { establishmentId: e3.id } }),
    ).toBe(1);
  });

  it('aísla /me por jugador: B no ve ni lee ni cancela la reserva de A', async () => {
    const ownA = await prisma.booking.findFirstOrThrow({
      where: { spaceId: s1, playerId: playerA.userId, startsAt: new Date(slotAt(day1, 9).startsAt) },
      select: { id: true },
    });

    const bookingB = await createOwnBooking(playerB.token, s1, slotAt(day1, 12)).expect(201);
    const bookingBId = bookingB.body.id as string;

    const listA = await bearer(
      request(server()).get('/api/v1/me/bookings'),
      playerA.token,
    ).expect(200);
    const idsA = (listA.body as { items: BookingBody[] }).items.map(
      (booking) => booking.id,
    );
    expect(idsA).toContain(ownA.id);
    expect(idsA).not.toContain(bookingBId);
    expect(
      (listA.body as { items: BookingBody[] }).items.every(
        (booking) => booking.playerId === playerA.userId,
      ),
    ).toBe(true);

    const filtered = await bearer(
      request(server()).get('/api/v1/me/bookings').query({ status: 'confirmed' }),
      playerA.token,
    ).expect(200);
    expect(
      (filtered.body as { items: BookingBody[] }).items.every(
        (booking) => booking.status === 'confirmed',
      ),
    ).toBe(true);

    // A playerId filter is accepted but only narrows: asking for B yields an
    // empty list, never B's booking.
    const filteredByOther = await bearer(
      request(server()).get('/api/v1/me/bookings').query({ playerId: playerB.userId }),
      playerA.token,
    ).expect(200);
    expect(filteredByOther.body).toMatchObject({
      items: [],
      hasMore: false,
    });

    const readForeign = await bearer(
      request(server()).get(`/api/v1/me/bookings/${bookingBId}`),
      playerA.token,
    ).expect(404);
    expect(readForeign.body.code).toBe('BOOKING_NOT_FOUND');

    const cancelForeign = await bearer(
      request(server()).post(`/api/v1/me/bookings/${bookingBId}/cancel`),
      playerA.token,
    ).expect(404);
    expect(cancelForeign.body.code).toBe('BOOKING_NOT_FOUND');

    const unchanged = await prisma.booking.findUnique({ where: { id: bookingBId } });
    expect(unchanged?.status).toBe(BookingStatus.confirmed);

    await bearer(
      request(server()).get(`/api/v1/me/bookings/${bookingBId}`),
      playerB.token,
    ).expect(200);
  });

  it('F-06: /me detail y cancelación autorizan sobre la reserva real (reserva ajena 404)', async () => {
    const created = await createOwnBooking(
      playerB.token,
      s1,
      slotAt(day3, 12),
    ).expect(201);
    const bookingId = created.body.id as string;

    const authorization = app.get<AuthorizationService>(AUTHORIZATION_SERVICE);
    const canSpy = jest.spyOn(authorization, 'can');
    // A2b added `decide()` so the guard can correlate cerbosCallId; when the
    // real service exposes it, the guard uses it instead of `can`.
    const decideSpy = jest.spyOn(
      authorization as unknown as {
        decide: (...args: unknown[]) => Promise<unknown>;
      },
      'decide',
    );

    try {
      const readForeign = await bearer(
        request(server()).get(`/api/v1/me/bookings/${bookingId}`),
        playerA.token,
      ).expect(404);
      expect(readForeign.body.code).toBe('BOOKING_NOT_FOUND');

      const cancelForeign = await bearer(
        request(server()).post(`/api/v1/me/bookings/${bookingId}/cancel`),
        playerA.token,
      ).expect(404);
      expect(cancelForeign.body.code).toBe('BOOKING_NOT_FOUND');

      const unchanged = await prisma.booking.findUnique({
        where: { id: bookingId },
      });
      expect(unchanged?.status).toBe(BookingStatus.confirmed);

      // The service-level check must use the real booking owner, not the
      // synthetic playerId the guard injects for `/me`.
      const realCalls = canSpy.mock.calls.filter(([, , , resource]) => {
        return (
          resource?.id === bookingId &&
          resource?.playerId === playerB.userId
        );
      });
      const readCallIndex = canSpy.mock.calls.findIndex(
        ([, , action, resource]) =>
          action === 'read' &&
          resource?.id === bookingId &&
          resource?.playerId === playerB.userId,
      );
      expect(readCallIndex).toBeGreaterThanOrEqual(0);
      expect(await canSpy.mock.results[readCallIndex].value).toBe(false);

      expect(realCalls.find(([, , action]) => action === 'read')?.[3]).toEqual(
        expect.objectContaining({
          id: bookingId,
          playerId: playerB.userId,
          establishmentId: e1.id,
          status: BookingStatus.confirmed,
          startsAt: created.body.startsAt,
          endsAt: created.body.endsAt,
        }),
      );

      const cancelCallIndex = canSpy.mock.calls.findIndex(
        ([, , action, resource]) =>
          action === 'cancel' &&
          resource?.id === bookingId &&
          resource?.playerId === playerB.userId,
      );
      expect(cancelCallIndex).toBeGreaterThanOrEqual(0);
      expect(await canSpy.mock.results[cancelCallIndex].value).toBe(false);
      expect(
        realCalls.find(([, , action]) => action === 'cancel')?.[3],
      ).toEqual(
        expect.objectContaining({
          id: bookingId,
          playerId: playerB.userId,
          establishmentId: e1.id,
          status: BookingStatus.confirmed,
        }),
      );

      // The guard still evaluated its own (synthetic) resource before the
      // service re-evaluated the real one: both layers ran. The guard uses
      // decide() when available; can() remains the service-level call.
      const guardCalls = decideSpy.mock.calls.filter((args) => {
        const resource = args[3] as
          | { id?: string; playerId?: string }
          | undefined;
        return (
          resource?.id === bookingId &&
          resource?.playerId === playerA.userId
        );
      });
      expect(guardCalls.length).toBeGreaterThanOrEqual(2);
    } finally {
      canSpy.mockRestore();
      decideSpy.mockRestore();
    }
  });

  it('BKG-05: staff/owner de E1 opera en E1; owner de E2 recibe 403 T y el espacio cruzado 404', async () => {
    const created = await createTenantBooking(
      staff1.token,
      e1.id,
      s1,
      playerA.userId,
      slotAt(day1, 13),
    ).expect(201);
    expect(created.body).toEqual(
      expect.objectContaining({
        establishmentId: e1.id,
        spaceId: s1,
        playerId: playerA.userId,
        createdByUserId: staff1.userId,
        paymentMethod: PaymentMethod.cash,
        totalMinor: '25000',
      }),
    );

    const e1List = await bearer(
      request(server()).get(`/api/v1/establishments/${e1.id}/bookings`),
      staff1.token,
    ).expect(200);
    const e1Items = (e1List.body as { items: BookingBody[] }).items;
    expect(e1Items.every((booking) => booking.establishmentId === e1.id)).toBe(true);
    expect(e1Items.length).toBeGreaterThanOrEqual(3);

    const owner2List = await bearer(
      request(server()).get(`/api/v1/establishments/${e1.id}/bookings`),
      owner2.token,
    ).expect(403);
    expect(owner2List.body.code).toBe('TENANT_FORBIDDEN');

    const owner2Create = await createTenantBooking(
      owner2.token,
      e1.id,
      s1,
      playerB.userId,
      slotAt(day1, 15),
    ).expect(403);
    expect(owner2Create.body.code).toBe('TENANT_FORBIDDEN');

    const owner2Patch = await bearer(
      request(server())
        .patch(`/api/v1/establishments/${e1.id}/bookings/${created.body.id as string}/status`)
        .send({ status: 'checked_in' }),
      owner2.token,
    ).expect(403);
    expect(owner2Patch.body.code).toBe('TENANT_FORBIDDEN');

    const staffInE2 = await bearer(
      request(server()).get(`/api/v1/establishments/${e2.id}/bookings`),
      staff1.token,
    ).expect(403);
    expect(staffInE2.body.code).toBe('TENANT_FORBIDDEN');

    // Tenant creation in E2 works for its owner; the E1 list must not leak it.
    const e2Booking = await createTenantBooking(
      owner2.token,
      e2.id,
      s2,
      playerB.userId,
      slotAt(day1, 16),
    ).expect(201);

    const e1ListAdmin = await bearer(
      request(server()).get(`/api/v1/establishments/${e1.id}/bookings`),
      admin.token,
    ).expect(200);
    const e1AdminIds = (e1ListAdmin.body as { items: BookingBody[] }).items.map(
      (booking) => booking.id,
    );
    expect(e1AdminIds).not.toContain(e2Booking.body.id as string);

    const adminCreate = await createTenantBooking(
      admin.token,
      e1.id,
      s1,
      playerB.userId,
      slotAt(day1, 14),
    ).expect(201);
    expect(adminCreate.body.establishmentId).toBe(e1.id);

    const crossTenant = await createTenantBooking(
      owner1.token,
      e1.id,
      s2,
      playerA.userId,
      slotAt(day1, 15),
    ).expect(404);
    expect(crossTenant.body.code).toBe('SPACE_NOT_FOUND');

    // BKG-05 database backstop: E1 + S2 violates the composite space FK.
    const badId = randomUUID();
    let dbError: unknown;
    try {
      await prisma.$executeRawUnsafe(
        `INSERT INTO "bookings" (
          "id", "public_code", "establishment_id", "space_id", "player_id",
          "created_by_user_id", "starts_at", "ends_at", "status", "payment_method",
          "total_minor", "currency", "created_at", "updated_at"
        ) VALUES ($1::uuid, $2, $3::uuid, $4::uuid, $5::uuid, $6::uuid,
                  $7::timestamptz, $8::timestamptz, 'confirmed', 'cash', 0, 'COP', NOW(), NOW())`,
        badId,
        `BKDIRECT${Date.now()}`,
        e1.id,
        s2,
        playerA.userId,
        owner1.userId,
        slotAt(day1, 17).startsAt,
        slotAt(day1, 17).endsAt,
      );
    } catch (error) {
      dbError = error;
    }

    expect(pgSqlState(dbError)).toBe('23503');
    expect(await prisma.booking.count({ where: { id: badId } })).toBe(0);
  });

  it('BKG-01: 20 POST concurrentes al mismo espacio/tiempo producen exactamente una reserva', async () => {
    const slot = slotAt(day1, 18);

    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        createOwnBooking(playerA.token, s1, slot),
      ),
    );

    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 409)).toHaveLength(19);
    expect(statuses.filter((status) => status === 500)).toHaveLength(0);

    for (const response of responses.filter((candidate) => candidate.status === 409)) {
      expect(response.body.code).toBe('SLOT_TAKEN');
      expect(Array.isArray(response.body.details?.alternatives)).toBe(true);
      expect(response.body.details.alternatives.length).toBeLessThanOrEqual(3);
    }

    const active = await prisma.booking.count({
      where: {
        spaceId: s1,
        status: {
          in: [
            BookingStatus.pending_payment,
            BookingStatus.confirmed,
            BookingStatus.checked_in,
          ],
        },
        startsAt: { lt: new Date(slot.endsAt) },
        endsAt: { gt: new Date(slot.startsAt) },
      },
    });
    expect(active).toBe(1);
  });

  it('BKG-02/BKG-03: idempotencia por actor, replay 200, hash distinto 409 y terminal 409', async () => {
    const slot = slotAt(day2, 10);
    const key = `K-A-${Date.now()}`;

    const first = await createOwnBooking(playerA.token, s1, slot, key).expect(201);
    const bookingId = first.body.id as string;

    const replay = await createOwnBooking(playerA.token, s1, slot, key).expect(200);
    expect(replay.headers['idempotent-replay']).toBe('true');
    expect(replay.body.id).toBe(bookingId);

    const reused = await createOwnBooking(playerA.token, s1, slotAt(day2, 11), key).expect(409);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const rowsForKey = await prisma.booking.findMany({
      where: { createdByUserId: playerA.userId, idempotencyKey: key },
    });
    expect(rowsForKey).toHaveLength(1);
    expect(rowsForKey[0].requestHash).toBe(
      computeBookingRequestHash({
        establishmentId: e1.id,
        spaceId: s1,
        playerId: playerA.userId,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        paymentMethod: PaymentMethod.cash,
      }),
    );

    await bearer(
      request(server()).post(`/api/v1/me/bookings/${bookingId}/cancel`),
      playerA.token,
    ).expect(200);

    const terminalReplay = await createOwnBooking(playerA.token, s1, slot, key).expect(409);
    expect(terminalReplay.body.code).toBe('INVALID_STATE');

    // The same key by another actor is a new idempotency namespace. The slot
    // was freed by A's cancellation, so B can book the exact same range.
    const otherActor = await createOwnBooking(playerB.token, s1, slot, key).expect(201);
    expect(otherActor.body.id).not.toBe(bookingId);
    expect(
      await prisma.booking.count({
        where: { idempotencyKey: key },
      }),
    ).toBe(2);

    // Concurrent same key/hash: the unique idempotency key and the GiST
    // exclusion can both fire, but all five callers must converge on one row.
    const concurrentSlot = slotAt(day2, 14);
    const concurrentKey = `K-CONC-${Date.now()}`;
    const concurrent = await Promise.all(
      Array.from({ length: 5 }, () =>
        createOwnBooking(playerA.token, s1, concurrentSlot, concurrentKey),
      ),
    );

    expect(concurrent.filter((response) => response.status === 201)).toHaveLength(1);
    expect(concurrent.filter((response) => response.status === 200)).toHaveLength(4);
    expect(new Set(concurrent.map((response) => response.body.id as string)).size).toBe(1);
    expect(
      await prisma.booking.count({
        where: { createdByUserId: playerA.userId, idempotencyKey: concurrentKey },
      }),
    ).toBe(1);
  });

  it('BKG-04: un hold pending_payment vencido se oculta por tiempo y el job lo libera', async () => {
    const slot = slotAt(day3, 10);
    const expiresAt = new Date(Date.now() - 60_000);

    const hold = await prisma.booking.create({
      data: {
        publicCode: `BKHOLD${Date.now()}`,
        establishmentId: e1.id,
        spaceId: s1,
        playerId: playerA.userId,
        createdByUserId: playerA.userId,
        startsAt: new Date(slot.startsAt),
        endsAt: new Date(slot.endsAt),
        status: BookingStatus.pending_payment,
        paymentMethod: PaymentMethod.cash,
        totalMinor: 25_000n,
        currency: 'COP',
        // First an unexpired hold hides the slot.
        expiresAt: new Date(Date.now() + 10 * 60_000),
      },
    });

    const whileHeld = await publicAvailability(e1.slug, day3);
    expect(slotOf(whileHeld, s1, slot.startsAt)).toBeUndefined();

    // Availability applies expires_at by time: once expired, the slot is free
    // even though the row is still pending_payment until the job runs.
    await prisma.booking.update({
      where: { id: hold.id },
      data: { expiresAt },
    });

    const beforeJob = await publicAvailability(e1.slug, day3);
    expect(slotOf(beforeJob, s1, slot.startsAt)).toBeDefined();

    const expiry = app.get(BookingsExpiryService);
    const firstRun = await expiry.expireHolds();
    expect(firstRun).toBeGreaterThanOrEqual(1);

    const expired = await prisma.booking.findUnique({ where: { id: hold.id } });
    expect(expired?.status).toBe(BookingStatus.expired);

    // Confirmed bookings are untouched by the expiry job.
    const confirmed = await prisma.booking.findFirstOrThrow({
      where: {
        spaceId: s1,
        startsAt: new Date(slotAt(day1, 9).startsAt),
        status: BookingStatus.confirmed,
      },
    });
    expect(confirmed.status).toBe(BookingStatus.confirmed);

    await expect(expiry.expireHolds()).resolves.toBe(0);

    const replacement = await createOwnBooking(playerA.token, s1, slot).expect(201);
    const active = await prisma.booking.count({
      where: {
        spaceId: s1,
        status: {
          in: [
            BookingStatus.pending_payment,
            BookingStatus.confirmed,
            BookingStatus.checked_in,
          ],
        },
        startsAt: { lt: new Date(slot.endsAt) },
        endsAt: { gt: new Date(slot.startsAt) },
      },
    });
    expect(active).toBe(1);
    expect(replacement.body.id).not.toBe(hold.id);

    // A late confirmation of an expired hold never revives it.
    const lateSlot = slotAt(day3, 11);
    const lateHold = await prisma.booking.create({
      data: {
        publicCode: `BKLATE${Date.now()}`,
        establishmentId: e1.id,
        spaceId: s1,
        playerId: playerA.userId,
        createdByUserId: playerA.userId,
        startsAt: new Date(lateSlot.startsAt),
        endsAt: new Date(lateSlot.endsAt),
        status: BookingStatus.pending_payment,
        paymentMethod: PaymentMethod.cash,
        totalMinor: 25_000n,
        currency: 'COP',
        expiresAt: new Date(Date.now() - 60_000),
      },
    });

    const lateConfirm = await bearer(
      request(server())
        .patch(`/api/v1/establishments/${e1.id}/bookings/${lateHold.id}/status`)
        .send({ status: 'confirmed' }),
      staff1.token,
    ).expect(409);
    expect(lateConfirm.body.code).toBe('BOOKING_EXPIRED');

    const reclaimed = await Promise.all([
      createOwnBooking(playerA.token, s1, lateSlot, undefined, PaymentMethod.card),
      createOwnBooking(playerB.token, s1, lateSlot, undefined, PaymentMethod.card),
    ]);
    expect(reclaimed.map((response) => response.status).sort()).toEqual([201, 409]);
    const winner = reclaimed.find((response) => response.status === 201)!;
    expect(new Date(winner.body.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(8 * 60_000);
    expect(new Date(winner.body.expiresAt).getTime()).toBeGreaterThan(Date.now());
    await expect(expiry.expireHolds()).resolves.toBe(0);

    expect(
      (await prisma.booking.findUnique({ where: { id: lateHold.id } }))?.status,
    ).toBe(BookingStatus.expired);
  });

  it('la disponibilidad pública y tenant excluye la franja reservada', async () => {
    const slot = slotAt(day4, 9);

    const before = await publicAvailability(e1.slug, day4);
    expect(slotOf(before, s3, slot.startsAt)).toEqual(
      expect.objectContaining({ priceMinor: '25000', currency: 'COP' }),
    );
    expect(slotOf(before, s3, slotAt(day4, 10).startsAt)).toBeDefined();

    await createOwnBooking(playerA.token, s3, slot).expect(201);

    const after = await publicAvailability(e1.slug, day4);
    expect(slotOf(after, s3, slot.startsAt)).toBeUndefined();
    expect(slotOf(after, s3, slotAt(day4, 10).startsAt)).toBeDefined();

    const tenant = await bearer(
      request(server())
        .get(`/api/v1/establishments/${e1.id}/spaces/${s3}/availability`)
        .query({ date: day4 }),
      staff1.token,
    ).expect(200);
    const tenantSlots = tenant.body.slots as Slot[];
    expect(tenantSlots.some((candidate) => candidate.startsAt === slot.startsAt)).toBe(false);
    expect(tenantSlots.some((candidate) => candidate.startsAt === slotAt(day4, 10).startsAt)).toBe(true);
  });

  it('BKG-06/BKG-07: franjas adyacentes, estado tenant, cancelación propia y ventana cerrada', async () => {
    // BKG-06: the adjacent [10:00,11:00) slot after [09:00,10:00) is free.
    const adjacent = await createOwnBooking(playerA.token, s1, slotAt(day1, 10)).expect(201);
    expect(adjacent.body.startsAt).toBe(slotAt(day1, 10).startsAt);

    const transitions = await createOwnBooking(playerA.token, s1, slotAt(day2, 12)).expect(201);
    const transitionsId = transitions.body.id as string;
    const logger = app.get(AppLogger);
    const info = jest.spyOn(logger.raw, 'info');

    const checkedIn = await bearer(
      request(server())
        .patch(`/api/v1/establishments/${e1.id}/bookings/${transitionsId}/status`)
        .send({ status: 'checked_in' }),
      staff1.token,
    ).expect(200);
    expect(checkedIn.body.status).toBe(BookingStatus.checked_in);

    const completed = await bearer(
      request(server())
        .patch(`/api/v1/establishments/${e1.id}/bookings/${transitionsId}/status`)
        .send({ status: 'completed' }),
      staff1.token,
    ).expect(200);
    expect(completed.body.status).toBe(BookingStatus.completed);

    const invalid = await bearer(
      request(server())
        .patch(`/api/v1/establishments/${e1.id}/bookings/${transitionsId}/status`)
        .send({ status: 'confirmed' }),
      staff1.token,
    ).expect(409);
    expect(invalid.body.code).toBe('INVALID_STATE');

    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'booking.status_changed',
        actorId: staff1.userId,
        bookingId: transitionsId,
        establishmentId: e1.id,
        fromStatus: BookingStatus.confirmed,
        toStatus: BookingStatus.checked_in,
        decision: 'allow',
      }),
      'booking.status_changed',
    );
    info.mockRestore();

    const cancellable = await createOwnBooking(playerA.token, s1, slotAt(day2, 13)).expect(201);
    const cancelled = await bearer(
      request(server()).post(`/api/v1/me/bookings/${cancellable.body.id as string}/cancel`),
      playerA.token,
    ).expect(200);
    expect(cancelled.body.status).toBe(BookingStatus.cancelled);

    const secondCancel = await bearer(
      request(server()).post(`/api/v1/me/bookings/${cancellable.body.id as string}/cancel`),
      playerA.token,
    ).expect(409);
    expect(secondCancel.body.code).toBe('INVALID_STATE');

    // F-01: the public API must reject a past slot...
    const pastSlot = slotAt(pastDay, 10);
    const pastRejected = await createOwnBooking(
      playerA.token,
      s1,
      pastSlot,
    ).expect(400);
    expect(pastRejected.body.code).toBe('VALIDATION_ERROR');
    expect(pastRejected.body.details).toEqual([
      { field: 'startsAt', constraints: ['isFuture'] },
    ]);

    // ...so the cancellation-window scenario is seeded directly in the DB.
    const past = await prisma.booking.create({
      data: {
        publicCode: `BKPAST${Date.now()}`,
        establishmentId: e1.id,
        spaceId: s1,
        playerId: playerA.userId,
        createdByUserId: playerA.userId,
        startsAt: new Date(pastSlot.startsAt),
        endsAt: new Date(pastSlot.endsAt),
        status: BookingStatus.confirmed,
        paymentMethod: PaymentMethod.cash,
        totalMinor: 25_000n,
        currency: 'COP',
      },
    });
    const closed = await bearer(
      request(server()).post(`/api/v1/me/bookings/${past.id}/cancel`),
      playerA.token,
    ).expect(409);
    expect(closed.body.code).toBe('CANCELLATION_WINDOW_CLOSED');
  });

  it('platform-admin sigue limitado a sus propias reservas en /me', async () => {
    const own = await createOwnBooking(admin.token, s1, slotAt(day1, 19)).expect(201);
    const ownId = own.body.id as string;

    const list = await bearer(
      request(server()).get('/api/v1/me/bookings'),
      admin.token,
    ).expect(200);
    const rows = (list.body as { items: BookingBody[] }).items;
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows.every((booking) => booking.playerId === admin.userId)).toBe(true);

    const foreign = await prisma.booking.findFirstOrThrow({
      where: { playerId: playerA.userId, spaceId: s1 },
      select: { id: true },
    });

    const foreignRead = await bearer(
      request(server()).get(`/api/v1/me/bookings/${foreign.id}`),
      admin.token,
    ).expect(404);
    expect(foreignRead.body.code).toBe('BOOKING_NOT_FOUND');

    const tenant = await bearer(
      request(server()).get(`/api/v1/establishments/${e1.id}/bookings`),
      admin.token,
    ).expect(200);
    const tenantIds = (tenant.body as { items: BookingBody[] }).items.map(
      (booking) => booking.id,
    );
    expect(tenantIds).toContain(foreign.id);
    expect(tenantIds).toContain(ownId);
  });

  describe('pago por transferencia', () => {
    const TRANSFER_KEY = 'llave-transferencia-e4-2026';
    const OTHER_TRANSFER_KEY = 'llave-transferencia-e2e';
    const ROTATED_KEY = 'llave-transferencia-rotada-2026';

    let e4: EstablishmentBody;
    let e5: EstablishmentBody;
    let s5: string;
    let s6: string;

    beforeAll(async () => {
      e4 = await createEstablishment(
        admin.token,
        'E2E Booking Transferencia',
        `e2e-booking-transfer-${Date.now()}`,
        owner2.userId,
        TRANSFER_KEY,
      );
      e5 = await createEstablishment(
        admin.token,
        'E2E Booking Sin Llave',
        `e2e-booking-sin-llave-${Date.now()}`,
        owner1.userId,
      );

      s5 = await createSpace(e4.id, `s5-${Date.now()}`, 'Cancha Transferencia');
      s6 = await createSpace(e5.id, `s6-${Date.now()}`, 'Cancha Sin Llave');

      // The admin create endpoint requires a key; the fixture clears it to
      // reproduce a pre-existing establishment without transfer configured.
      await prisma.establishment.update({
        where: { id: e5.id },
        data: { transferKey: null },
      });
    });

    it('congela la llave al crear por transferencia y no la expone en la reserva', async () => {
      const transferSlot = slotAt(day6, 15);
      const created = await createOwnBooking(
        playerA.token,
        s5,
        transferSlot,
        undefined,
        PaymentMethod.transfer,
      ).expect(201);

      expect(created.body.paymentMethod).toBe(PaymentMethod.transfer);
      expect(created.body).not.toHaveProperty('transferKeySnapshot');
      expect(created.body).not.toHaveProperty('transferKey');
      expect(JSON.stringify(created.body)).not.toContain(TRANSFER_KEY);

      const stored = await prisma.booking.findUniqueOrThrow({
        where: { id: created.body.id as string },
        select: { paymentMethod: true, transferKeySnapshot: true },
      });
      expect(stored.paymentMethod).toBe(PaymentMethod.transfer);
      expect(stored.transferKeySnapshot).toBe(TRANSFER_KEY);

      // The snapshot comes from the booking's own establishment: another
      // venue keeps its distinct key even in the same test run.
      const otherVenue = await createOwnBooking(
        playerB.token,
        s3,
        slotAt(day6, 15),
        undefined,
        PaymentMethod.transfer,
      ).expect(201);
      const otherStored = await prisma.booking.findUniqueOrThrow({
        where: { id: otherVenue.body.id as string },
        select: { transferKeySnapshot: true },
      });
      expect(otherStored.transferKeySnapshot).toBe(OTHER_TRANSFER_KEY);
      expect(otherStored.transferKeySnapshot).not.toBe(stored.transferKeySnapshot);

      const cash = await createOwnBooking(
        playerA.token,
        s5,
        slotAt(day6, 16),
        undefined,
        PaymentMethod.cash,
      ).expect(201);
      const cashStored = await prisma.booking.findUniqueOrThrow({
        where: { id: cash.body.id as string },
        select: { transferKeySnapshot: true },
      });
      expect(cashStored.transferKeySnapshot).toBeNull();

      const list = await bearer(
        request(server()).get('/api/v1/me/bookings'),
        playerA.token,
      ).expect(200);
      expect(JSON.stringify(list.body)).not.toContain(TRANSFER_KEY);

      const detail = await bearer(
        request(server()).get(`/api/v1/me/bookings/${created.body.id as string}`),
        playerA.token,
      ).expect(200);
      expect(detail.body).not.toHaveProperty('transferKey');
      expect(detail.body).not.toHaveProperty('transferKeySnapshot');
      expect(JSON.stringify(detail.body)).not.toContain(TRANSFER_KEY);
    });

    it('rotar la llave no altera las reservas existentes y las nuevas usan la nueva', async () => {
      const oldBooking = await createOwnBooking(
        playerA.token,
        s5,
        slotAt(day6, 17),
        undefined,
        PaymentMethod.transfer,
      ).expect(201);

      const rotated = await bearer(
        request(server())
          .put(`/api/v1/establishments/${e4.id}/transfer-key`)
          .send({ transferKey: ROTATED_KEY }),
        owner2.token,
      ).expect(200);
      expect(rotated.body.transferKey).toBe(ROTATED_KEY);

      const oldStored = await prisma.booking.findUniqueOrThrow({
        where: { id: oldBooking.body.id as string },
        select: { transferKeySnapshot: true },
      });
      expect(oldStored.transferKeySnapshot).toBe(TRANSFER_KEY);

      const fresh = await createOwnBooking(
        playerA.token,
        s5,
        slotAt(day6, 18),
        undefined,
        PaymentMethod.transfer,
      ).expect(201);
      const freshStored = await prisma.booking.findUniqueOrThrow({
        where: { id: fresh.body.id as string },
        select: { transferKeySnapshot: true },
      });
      expect(freshStored.transferKeySnapshot).toBe(ROTATED_KEY);
    });

    it('entrega la llave solo al jugador dueño, por transferencia y pendiente de pago', async () => {
      const pending = await createOwnBooking(
        playerA.token,
        s5,
        slotAt(day6, 19),
        undefined,
        PaymentMethod.transfer,
      ).expect(201);
      const pendingId = pending.body.id as string;
      expect(pending.body.status).toBe(BookingStatus.confirmed);
      const confirmedInstructions = await bearer(
        request(server()).get(`/api/v1/me/bookings/${pendingId}/transfer-instructions`),
        playerA.token,
      ).expect(200);
      expect(confirmedInstructions.body).toMatchObject({
        status: BookingStatus.confirmed, transferKey: ROTATED_KEY, expiresAt: null,
      });
      const unchanged = await bearer(
        request(server()).get(`/api/v1/me/bookings/${pendingId}`), playerA.token,
      ).expect(200);
      expect(unchanged.body.status).toBe(BookingStatus.confirmed);
      expect(unchanged.body.establishment).toMatchObject({ name: e4.name, slug: e4.slug, timezone: TIMEZONE });
      expect(unchanged.body.space.name).toEqual(expect.any(String));
      expect(unchanged.body).toHaveProperty('paymentStatus');
      expect(unchanged.body).not.toHaveProperty('transferKey');

      const expiresAt = new Date(Date.now() + 10 * 60_000);

      await prisma.booking.update({
        where: { id: pendingId },
        data: {
          status: BookingStatus.pending_payment,
          expiresAt,
        },
      });

      const response = await bearer(
        request(server()).get(`/api/v1/me/bookings/${pendingId}/transfer-instructions`),
        playerA.token,
      ).expect(200);

      expect(response.body).toEqual({
        bookingId: pendingId,
        publicCode: pending.body.publicCode,
        paymentMethod: PaymentMethod.transfer,
        status: BookingStatus.pending_payment,
        totalMinor: '25000',
        currency: 'COP',
        expiresAt: expiresAt.toISOString(),
        transferKey: ROTATED_KEY,
      });

      // Another player, staff from another establishment and platform-admin
      // cannot see the key: ownership is enforced before any condition.
      for (const token of [playerB.token, staff1.token, admin.token]) {
        const denied = await bearer(
          request(server()).get(
            `/api/v1/me/bookings/${pendingId}/transfer-instructions`,
          ),
          token,
        ).expect(404);
        expect(denied.body.code).toBe('BOOKING_NOT_FOUND');
        expect(JSON.stringify(denied.body)).not.toContain(ROTATED_KEY);
      }

      // The public establishment profile never exposes the key.
      const publicProfile = await request(server())
        .get(`/api/v1/public/establishments/${e4.slug}`)
        .expect(200);
      expect(publicProfile.body).not.toHaveProperty('transferKey');
      expect(JSON.stringify(publicProfile.body)).not.toContain(ROTATED_KEY);

      // A pending cash booking is rejected without the key.
      const cash = await prisma.booking.findFirstOrThrow({
        where: { playerId: playerA.userId, spaceId: s5, paymentMethod: PaymentMethod.cash },
        select: { id: true },
      });
      await prisma.booking.update({
        where: { id: cash.id },
        data: { status: BookingStatus.pending_payment, expiresAt },
      });
      const cashDenied = await bearer(
        request(server()).get(`/api/v1/me/bookings/${cash.id}/transfer-instructions`),
        playerA.token,
      ).expect(409);
      expect(cashDenied.body.code).toBe('PAYMENT_METHOD_NOT_TRANSFER');
      expect(JSON.stringify(cashDenied.body)).not.toContain(TRANSFER_KEY);

      // Cancelled transfers must never disclose payment instructions.
      const confirmed = await prisma.booking.findFirstOrThrow({
        where: {
          playerId: playerA.userId,
          spaceId: s5,
          paymentMethod: PaymentMethod.transfer,
          status: BookingStatus.confirmed,
        },
        select: { id: true },
      });
      await prisma.booking.update({
        where: { id: confirmed.id }, data: { status: BookingStatus.cancelled },
      });
      const confirmedDenied = await bearer(
        request(server()).get(
          `/api/v1/me/bookings/${confirmed.id}/transfer-instructions`,
        ),
        playerA.token,
      ).expect(409);
      expect(confirmedDenied.body.code).toBe('BOOKING_NOT_PENDING_PAYMENT');

      // An expired hold is not payable even while its status is pending.
      await prisma.booking.update({
        where: { id: confirmed.id },
        data: {
          status: BookingStatus.pending_payment,
          expiresAt: new Date(Date.now() - 60_000),
        },
      });
      const expired = await bearer(
        request(server()).get(
          `/api/v1/me/bookings/${confirmed.id}/transfer-instructions`,
        ),
        playerA.token,
      ).expect(409);
      expect(expired.body.code).toBe('BOOKING_EXPIRED');

      // Legacy/handmade transfer rows without a snapshot never fall back to
      // the establishment's current key.
      const legacy = await prisma.booking.create({
        data: {
          publicCode: `BKLEGACY${Date.now()}`,
          establishmentId: e4.id,
          spaceId: s5,
          playerId: playerA.userId,
          createdByUserId: playerA.userId,
          startsAt: new Date(slotAt(day6, 20).startsAt),
          endsAt: new Date(slotAt(day6, 20).endsAt),
          status: BookingStatus.pending_payment,
          paymentMethod: PaymentMethod.transfer,
          totalMinor: 25_000n,
          currency: 'COP',
          expiresAt,
        },
      });
      const legacyDenied = await bearer(
        request(server()).get(
          `/api/v1/me/bookings/${legacy.id}/transfer-instructions`,
        ),
        playerA.token,
      ).expect(409);
      expect(legacyDenied.body.code).toBe('TRANSFER_KEY_NOT_AVAILABLE');
      expect(JSON.stringify(legacyDenied.body)).not.toContain(ROTATED_KEY);
    });

    it('bloquea la transferencia sin llave en ambos altas y permite efectivo y tarjeta', async () => {
      const before = await prisma.booking.count({ where: { spaceId: s6 } });

      const ownDenied = await createOwnBooking(
        playerA.token,
        s6,
        slotAt(day6, 9),
        undefined,
        PaymentMethod.transfer,
      ).expect(422);
      expect(ownDenied.body.code).toBe('TRANSFER_KEY_REQUIRED');

      const tenantDenied = await createTenantBooking(
        owner1.token,
        e5.id,
        s6,
        playerB.userId,
        slotAt(day6, 10),
        PaymentMethod.transfer,
      ).expect(422);
      expect(tenantDenied.body.code).toBe('TRANSFER_KEY_REQUIRED');

      expect(await prisma.booking.count({ where: { spaceId: s6 } })).toBe(before);

      const cash = await createOwnBooking(
        playerA.token,
        s6,
        slotAt(day6, 11),
        undefined,
        PaymentMethod.cash,
      ).expect(201);
      const card = await createOwnBooking(
        playerA.token,
        s6,
        slotAt(day6, 12),
        undefined,
        PaymentMethod.card,
      ).expect(201);
      const tenantCash = await createTenantBooking(
        owner1.token,
        e5.id,
        s6,
        playerB.userId,
        slotAt(day6, 13),
        PaymentMethod.cash,
      ).expect(201);

      const snapshots = await prisma.booking.findMany({
        where: {
          id: {
            in: [
              cash.body.id as string,
              card.body.id as string,
              tenantCash.body.id as string,
            ],
          },
        },
        select: { transferKeySnapshot: true },
      });
      expect(snapshots).toHaveLength(3);
      expect(snapshots.every((row) => row.transferKeySnapshot === null)).toBe(true);
    });

    it('el replay idempotente sigue funcionando aunque la sede pierda la llave', async () => {
      const slot = slotAt(day6, 14);
      const key = `K-TRANSFER-REPLAY-${Date.now()}`;

      const first = await createOwnBooking(
        playerA.token,
        s5,
        slot,
        key,
        PaymentMethod.transfer,
      ).expect(201);

      // Clearing the key blocks new transfers but must not invalidate a
      // previously created booking or its idempotent replay.
      await bearer(
        request(server())
          .put(`/api/v1/establishments/${e4.id}/transfer-key`)
          .send({ transferKey: null }),
        owner2.token,
      ).expect(200);

      const replay = await createOwnBooking(
        playerA.token,
        s5,
        slot,
        key,
        PaymentMethod.transfer,
      ).expect(200);
      expect(replay.headers['idempotent-replay']).toBe('true');
      expect(replay.body.id).toBe(first.body.id);

      const blocked = await createOwnBooking(
        playerA.token,
        s5,
        slotAt(day6, 13),
        undefined,
        PaymentMethod.transfer,
      ).expect(422);
      expect(blocked.body.code).toBe('TRANSFER_KEY_REQUIRED');

      await bearer(
        request(server())
          .put(`/api/v1/establishments/${e4.id}/transfer-key`)
          .send({ transferKey: ROTATED_KEY }),
        owner2.token,
      ).expect(200);
    });
  });


  describe('notificaciones de reserva', () => {
    function formatExpectedStart(startsAt: string): string {
      return new Intl.DateTimeFormat('es-CO', {
        timeZone: TIMEZONE,
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(startsAt));
    }

    it('una reserva propia nueva encola el correo de confirmación', async () => {
      const slot = slotAt(day5, 9);
      const created = await createOwnBooking(playerA.token, s1, slot).expect(201);
      const publicCode = created.body.publicCode as string;

      const email = await waitForEmail(
        (candidate) =>
          candidate.kind === 'created' &&
          candidate.details.publicCode === publicCode,
      );

      expect(email.to).toBe(playerA.email.toLowerCase());
      expect(email.details).toEqual({
        publicCode,
        establishmentName: 'E2E Booking Norte',
        spaceName: 'Cancha 1',
        startsAt: formatExpectedStart(slot.startsAt),
        amount: '$\u00a025.000',
        address: null,
        cancellationPolicy: null,
      });
      // Bogotá wall clock, not the UTC instant of the slot.
      expect(email.details.startsAt).toContain('09:00');
    });

    it('una reserva creada por el establecimiento notifica al jugador y su cancelación también', async () => {
      const slot = slotAt(day5, 10);
      const created = await createTenantBooking(
        staff1.token,
        e1.id,
        s1,
        playerB.userId,
        slot,
      ).expect(201);
      const bookingId = created.body.id as string;
      const publicCode = created.body.publicCode as string;

      const createdEmail = await waitForEmail(
        (candidate) =>
          candidate.kind === 'created' &&
          candidate.details.publicCode === publicCode,
      );
      expect(createdEmail.to).toBe(playerB.email.toLowerCase());

      const cancelled = await bearer(
        request(server())
          .patch(`/api/v1/establishments/${e1.id}/bookings/${bookingId}/status`)
          .send({ status: 'cancelled' }),
        staff1.token,
      ).expect(200);
      expect(cancelled.body.status).toBe(BookingStatus.cancelled);

      const cancelledEmail = await waitForEmail(
        (candidate) =>
          candidate.kind === 'cancelled' &&
          candidate.details.publicCode === publicCode,
      );
      expect(cancelledEmail.to).toBe(playerB.email.toLowerCase());
    });

    it('cancelar una reserva propia encola el correo de cancelación', async () => {
      const slot = slotAt(day5, 11);
      const created = await createOwnBooking(playerA.token, s1, slot).expect(201);
      const bookingId = created.body.id as string;
      const publicCode = created.body.publicCode as string;

      await waitForEmail(
        (candidate) =>
          candidate.kind === 'created' &&
          candidate.details.publicCode === publicCode,
      );

      await bearer(
        request(server()).post(`/api/v1/me/bookings/${bookingId}/cancel`),
        playerA.token,
      ).expect(200);

      const email = await waitForEmail(
        (candidate) =>
          candidate.kind === 'cancelled' &&
          candidate.details.publicCode === publicCode,
      );
      expect(email.to).toBe(playerA.email.toLowerCase());
    });

    it('el replay idempotente no envía un segundo correo', async () => {
      const slot = slotAt(day5, 12);
      const key = `K-NOTIF-${Date.now()}`;

      const first = await createOwnBooking(playerA.token, s1, slot, key).expect(201);
      const publicCode = first.body.publicCode as string;

      await waitForEmail(
        (candidate) =>
          candidate.kind === 'created' &&
          candidate.details.publicCode === publicCode,
      );
      const beforeReplay = sentBookingEmails.filter(
        (candidate) => candidate.details.publicCode === publicCode,
      ).length;
      expect(beforeReplay).toBe(1);

      const replay = await createOwnBooking(playerA.token, s1, slot, key).expect(200);
      expect(replay.body.id).toBe(first.body.id);

      await settleNotifications();
      expect(
        sentBookingEmails.filter(
          (candidate) => candidate.details.publicCode === publicCode,
        ),
      ).toHaveLength(beforeReplay);
    });

    it('un fallo del mailer se registra y no rompe la reserva', async () => {
      await settleNotifications();
      const logger = app.get(AppLogger);
      const errorSpy = jest.spyOn(logger.raw, 'error');

      try {
        failNextBookingEmail = true;
        const created = await createOwnBooking(
          playerA.token,
          s1,
          slotAt(day5, 13),
        ).expect(201);
        const bookingId = created.body.id as string;
        const publicCode = created.body.publicCode as string;

        const deadline = Date.now() + 5_000;
        let failure: unknown;
        while (Date.now() < deadline && !failure) {
          failure = errorSpy.mock.calls.find(([entry]) => {
            const candidate = entry as { event?: string; bookingId?: string };
            return (
              candidate.event === 'booking_notification_failed' &&
              candidate.bookingId === bookingId
            );
          });
          if (!failure) {
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        }

        expect(failure).toEqual([
          expect.objectContaining({
            event: 'booking_notification_failed',
            bookingId,
            notification: 'created',
            errorName: 'Error',
          }),
          'booking_notification_failed',
        ]);

        const stored = await prisma.booking.findUnique({
          where: { id: bookingId },
        });
        expect(stored?.status).toBe(BookingStatus.confirmed);
        expect(stored?.publicCode).toBe(publicCode);
        expect(
          sentBookingEmails.some(
            (candidate) => candidate.details.publicCode === publicCode,
          ),
        ).toBe(false);
      } finally {
        errorSpy.mockRestore();
      }
    });
  });

  describe('avisos internos de reserva', () => {
    async function noticeFor(bookingId: string, kind: 'created' | 'cancelled' = 'created') {
      return prisma.bookingNotice.findUnique({
        where: { bookingId_kind: { bookingId, kind } },
        include: { deliveries: true },
      });
    }

    function listNotices(
      token: string,
      establishmentId: string,
    ): request.Test {
      return bearer(
        request(server()).get(
          `/api/v1/establishments/${establishmentId}/booking-notices`,
        ),
        token,
      );
    }

    it('al crear la reserva avisa al Administrador y, con la opción activa, al Dueño', async () => {
      const slot = slotAt(day6, 15);
      const created = await createOwnBooking(playerA.token, s1, slot).expect(201);
      const bookingId = created.body.id as string;

      const notice = await noticeFor(bookingId);
      expect(notice).toMatchObject({
        establishmentId: e1.id,
        bookingId,
        spaceId: s1,
        playerId: playerA.userId,
        startsAt: new Date(slot.startsAt),
        endsAt: new Date(slot.endsAt),
        totalMinor: 25_000n,
        currency: 'COP',
        paymentMethod: PaymentMethod.cash,
        status: 'delivered',
        attempts: 1,
        failureReason: null,
      });
      expect(
        notice?.deliveries.map((delivery) => delivery.recipientUserId).sort(),
      ).toEqual([staff1.userId, owner1.userId].sort());
      expect(
        notice?.deliveries.some(
          (delivery) => delivery.recipientUserId === playerA.userId,
        ),
      ).toBe(false);
    });

    it('cada destinatario lee su aviso y llega a la reserva', async () => {
      const slot = slotAt(day6, 16);
      const created = await createOwnBooking(playerA.token, s1, slot).expect(201);
      const bookingId = created.body.id as string;
      const publicCode = created.body.publicCode as string;

      const staffList = await listNotices(staff1.token, e1.id).expect(200);
      const staffNotice = (staffList.body as Array<Record<string, unknown>>).find(
        (notice) => notice.bookingId === bookingId,
      );
      expect(staffNotice).toMatchObject({
        bookingId,
        bookingPublicCode: publicCode,
        space: { id: s1, name: 'Cancha 1' },
        client: { id: playerA.userId },
        totalMinor: '25000',
        currency: 'COP',
        paymentMethod: PaymentMethod.cash,
        recipient: { role: 'staff', status: 'delivered' },
      });

      const ownerList = await listNotices(owner1.token, e1.id).expect(200);
      const ownerNotice = (ownerList.body as Array<Record<string, unknown>>).find(
        (notice) => notice.bookingId === bookingId,
      );
      expect(ownerNotice).toMatchObject({
        bookingId,
        recipient: { role: 'owner', status: 'delivered' },
      });

      // El aviso apunta a la reserva real del establecimiento.
      const bookings = await bearer(
        request(server()).get(`/api/v1/establishments/${e1.id}/bookings`),
        owner1.token,
      ).expect(200);
      expect(
        (bookings.body as { items: BookingBody[] }).items.some(
          (booking) => booking.id === bookingId,
        ),
      ).toBe(true);
    });

    it('con la opción apagada el Dueño no es destinatario aunque el Administrador sí', async () => {
      const slot = slotAt(day6, 17);
      const created = await createTenantBooking(
        owner2.token,
        e2.id,
        s2,
        playerB.userId,
        slot,
      ).expect(201);
      const bookingId = created.body.id as string;

      const notice = await noticeFor(bookingId);
      expect(notice?.status).toBe('delivered');
      expect(
        notice?.deliveries.map((delivery) => delivery.recipientUserId),
      ).toEqual([staff2.userId]);

      const ownerList = await listNotices(owner2.token, e2.id).expect(200);
      expect(
        (ownerList.body as Array<Record<string, unknown>>).some(
          (candidate) => candidate.bookingId === bookingId,
        ),
      ).toBe(false);

      const staffList = await listNotices(staff2.token, e2.id).expect(200);
      expect(
        (staffList.body as Array<Record<string, unknown>>).some(
          (candidate) => candidate.bookingId === bookingId,
        ),
      ).toBe(true);
    });

    it('al activar notifyOwnerOnBooking el Dueño entra en los siguientes avisos', async () => {
      const updated = await bearer(
        request(server())
          .patch(`/api/v1/establishments/${e2.id}`)
          .send({ notifyOwnerOnBooking: true }),
        owner2.token,
      ).expect(200);
      expect(updated.body.notifyOwnerOnBooking).toBe(true);

      const slot = slotAt(day6, 18);
      const created = await createTenantBooking(
        owner2.token,
        e2.id,
        s2,
        playerB.userId,
        slot,
      ).expect(201);
      const bookingId = created.body.id as string;

      const notice = await noticeFor(bookingId);
      expect(
        notice?.deliveries.map((delivery) => delivery.recipientUserId).sort(),
      ).toEqual([staff2.userId, owner2.userId].sort());

      const ownerList = await listNotices(owner2.token, e2.id).expect(200);
      expect(
        (ownerList.body as Array<Record<string, unknown>>).some(
          (candidate) => candidate.bookingId === bookingId,
        ),
      ).toBe(true);
    });

    it('sin Administrador y con el Dueño apagado registra el fallo sin cruzar de sede', async () => {
      const slot = slotAt(day6, 19);
      const created = await createTenantBooking(
        owner1.token,
        e4.id,
        s5,
        playerB.userId,
        slot,
      ).expect(201);
      const bookingId = created.body.id as string;

      const notice = await noticeFor(bookingId);
      expect(notice).toMatchObject({
        establishmentId: e4.id,
        bookingId,
        status: 'failed',
        attempts: 1,
        failureReason: 'NO_RECIPIENTS',
      });
      expect(notice?.nextAttemptAt).toBeInstanceOf(Date);
      expect(notice?.deliveries).toEqual([]);

      // El Dueño de E4 no recibe el aviso en E4 ni aparece en otra sede.
      const e4List = await listNotices(owner1.token, e4.id).expect(200);
      expect(
        (e4List.body as Array<Record<string, unknown>>).some(
          (candidate) => candidate.bookingId === bookingId,
        ),
      ).toBe(false);

      const e1List = await listNotices(owner1.token, e1.id).expect(200);
      expect(
        (e1List.body as Array<Record<string, unknown>>).some(
          (candidate) => candidate.bookingId === bookingId,
        ),
      ).toBe(false);
    });

    it('crear y cancelar dejan avisos distintos con el mismo contenido de push', async () => {
      // Día y hora libres dentro del horario operativo (8:00-20:00) de la cancha.
      const slot = slotAt(localDate(7), 9);
      const created = await createOwnBooking(playerA.token, s1, slot).expect(201);
      const bookingId = created.body.id as string;

      await bearer(
        request(server()).post(`/api/v1/me/bookings/${bookingId}/cancel`),
        playerA.token,
      ).expect(200);

      const createdNotice = await noticeFor(bookingId, 'created');
      const cancelledNotice = await noticeFor(bookingId, 'cancelled');

      expect(createdNotice).toMatchObject({
        kind: 'created',
        spaceId: s1,
        totalMinor: 25_000n,
      });
      expect(cancelledNotice).toMatchObject({
        kind: 'cancelled',
        spaceId: s1,
        totalMinor: 25_000n,
        status: 'delivered',
      });
      expect(cancelledNotice?.id).not.toBe(createdNotice?.id);

      // Sin dispositivos registrados el aviso persiste y el push queda
      // `skipped_no_device`, con cancha, horario, cliente, pago y enlace.
      const pushes = await prisma.notificationPush.findMany({
        where: { dedupeKey: { startsWith: `booking_notice:${bookingId}:` } },
        orderBy: { dedupeKey: 'asc' },
      });
      const pushFor = (kind: string) =>
        pushes.find(
          (push) =>
            push.dedupeKey === `booking_notice:${bookingId}:${kind}:${staff1.userId}`,
        );

      const createdPush = pushFor('created');
      const cancelledPush = pushFor('cancelled');
      expect(createdPush?.status).toBe('skipped_no_device');
      expect(cancelledPush?.status).toBe('skipped_no_device');

      const dataOf = (payload: unknown) =>
        (payload as { data: Record<string, unknown> }).data;
      const createdData = dataOf(createdPush?.payload);
      const cancelledData = dataOf(cancelledPush?.payload);

      expect(createdData).toMatchObject({
        event: 'reserva.creada',
        space: { id: s1, name: 'Cancha 1' },
        client: { id: playerA.userId },
        payment: { method: PaymentMethod.cash, totalMinor: '25000' },
        url: `/reservas/${bookingId}`,
      });
      expect(cancelledData.event).toBe('reserva.cancelada');
      expect({ ...cancelledData, event: null }).toEqual({
        ...createdData,
        event: null,
      });
    });

    it('el destinatario marca leído su aviso y deja de listarse como no leído', async () => {
      const slot = slotAt(localDate(7), 10);
      const created = await createOwnBooking(playerA.token, s1, slot).expect(201);
      const bookingId = created.body.id as string;

      const staffList = await listNotices(staff1.token, e1.id).expect(200);
      const notice = (
        staffList.body as Array<{
          id: string;
          bookingId: string;
          kind: string;
          recipient: { readAt: string | null };
        }>
      ).find((candidate) => candidate.bookingId === bookingId);

      expect(notice).toMatchObject({
        kind: 'created',
        recipient: { readAt: null },
      });

      const read = await bearer(
        request(server()).post(
          `/api/v1/establishments/${e1.id}/booking-notices/${notice?.id}/read`,
        ),
        staff1.token,
      ).expect(200);
      expect(read.body.noticeId).toBe(notice?.id);
      expect(typeof read.body.readAt).toBe('string');

      // Repetir la marca es idempotente.
      const again = await bearer(
        request(server()).post(
          `/api/v1/establishments/${e1.id}/booking-notices/${notice?.id}/read`,
        ),
        staff1.token,
      ).expect(200);
      expect(again.body.readAt).toBe(read.body.readAt);

      const unread = await bearer(
        request(server()).get(
          `/api/v1/establishments/${e1.id}/booking-notices?unread=true`,
        ),
        staff1.token,
      ).expect(200);
      expect(
        (unread.body as Array<{ id: string }>).some(
          (candidate) => candidate.id === notice?.id,
        ),
      ).toBe(false);

      // Un aviso del que el actor no es destinatario responde 404 y no revela
      // que exista: en e4 no hay Administrador y el Dueño tiene el aviso
      // apagado, así que el aviso se persiste sin entregas.
      const orphan = await createTenantBooking(
        owner1.token,
        e4.id,
        s5,
        playerB.userId,
        slotAt(localDate(7), 11),
      ).expect(201);
      const orphanNotice = await noticeFor(orphan.body.id as string);
      expect(orphanNotice?.status).toBe('failed');
      expect(orphanNotice?.deliveries).toEqual([]);

      const foreign = await bearer(
        request(server()).post(
          `/api/v1/establishments/${e4.id}/booking-notices/${orphanNotice?.id}/read`,
        ),
        owner1.token,
      ).expect(404);
      expect(foreign.body.code).toBe('NOTICE_NOT_FOUND');
    });

    it('aísla la bandeja por sede y por membresía', async () => {
      const playerDenied = await listNotices(playerA.token, e1.id).expect(403);
      expect(playerDenied.body.code).toBe('TENANT_FORBIDDEN');

      const crossTenant = await listNotices(owner2.token, e1.id).expect(403);
      expect(crossTenant.body.code).toBe('TENANT_FORBIDDEN');

      await request(server())
        .get(`/api/v1/establishments/${e1.id}/booking-notices`)
        .set('Origin', ORIGIN)
        .expect(401);
    });
  });
});
