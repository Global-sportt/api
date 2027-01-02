import { createHash } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  GroupScope,
  PaymentMethod,
  SpaceStatus,
} from '@prisma/client';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { AppConfigService } from '@/config/app-config.service';
import {
  AUTHORIZATION_SERVICE,
  PLAN_KIND,
  type AuthorizationService,
  type QueryPlan,
} from '@/common/authz/authorization.types';
import { wallClockToUtc } from '@/common/time/zoned-time';
import { PrismaService } from '@/prisma/prisma.service';
import { withE2eEstablishmentOnboarding } from './support/e2e-establishment-body';
import { buildE2eRegisterBody } from './support/e2e-register-body';

jest.setTimeout(120_000);

const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'frase-segura-2026';
const TIMEZONE = 'America/Bogota';

// Values set by test/e2e/support/setup-env.ts: the gateway runs with the real signature and
// payload rules but creates sessions locally.
const CUSTOMER_ID = 'test-customer-id';
const P_KEY = 'test-p-key';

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

interface CardPaymentEntry {
  id: string;
  reference: string;
  status: string;
  currency: string;
  bookingAmountMinor: string;
  platformFeeMinor: string;
  gatewayFeeEstimatedMinor: string;
  totalMinor: string;
  settlement: { id: string; status: string; reference: string | null } | null;
  booking: { id: string; status: string };
}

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
      return { kind: PLAN_KIND.ALWAYS_DENIED };
    },
  };
}

let app: INestApplication;
let prisma: PrismaService;
let ipCounter = 1200;

function server() {
  return app.getHttpServer();
}

function nextIp(): string {
  ipCounter += 1;
  return `10.91.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

async function registerUser(label: string): Promise<TestUser> {
  const ip = nextIp();
  const email = `e2e-card-${label}-${Date.now()}-${ipCounter}@example.com`;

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
  if (!group) throw new Error('Falta el grupo global platform-admin');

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
          transferKey: 'llave-transferencia-card-e2e',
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
  priceMinor: bigint,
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
            amountMinor: priceMinor,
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

function slotAt(date: string, hour: number): Slot {
  return {
    startsAt: wallClockToUtc(date, hour * 60, TIMEZONE).instant.toISOString(),
    endsAt: wallClockToUtc(date, hour * 60 + 60, TIMEZONE).instant.toISOString(),
  };
}

function createOwnBooking(
  token: string,
  spaceId: string,
  slot: Slot,
  paymentMethod: PaymentMethod = PaymentMethod.card,
): request.Test {
  return bearer(
    request(server())
      .post('/api/v1/bookings')
      .send({ spaceId, paymentMethod, ...slot }),
    token,
  );
}

function startCardPayment(
  token: string,
  bookingId: string,
  base = '/api/v1/me/bookings',
): request.Test {
  return bearer(
    request(server()).post(`${base}/${bookingId}/card-payment`).send({}),
    token,
  );
}

/** Signature documented by the provider, over the fields it signs. */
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

function confirmation(
  reference: string,
  overrides: Record<string, string> = {},
): Record<string, string> {
  const base = {
    ref_payco: `payco-${reference}`,
    x_ref_payco: `payco-${reference}`,
    x_id_invoice: reference,
    x_transaction_id: `tx-${reference}`,
    x_amount: '106827.00',
    x_currency_code: 'COP',
    x_response: 'Aceptada',
    x_transaction_state: 'Aceptada',
    x_test_request: 'true',
  };
  const merged = { ...base, ...overrides };
  return {
    ...merged,
    // An explicit signature in the overrides is kept: that is how the forged
    // payloads are built.
    x_signature:
      overrides.x_signature ??
      signature({
        refPayco: merged.x_ref_payco,
        transactionId: merged.x_transaction_id,
        amount: merged.x_amount,
        currency: merged.x_currency_code,
      }),
  };
}

describe('Pago con tarjeta y libro de liquidación (e2e)', () => {
  let admin: TestUser;
  let owner1: TestUser;
  let owner2: TestUser;
  let staff1: TestUser;
  let playerA: TestUser;
  let e1: EstablishmentBody;
  let e2: EstablishmentBody;
  let s100: string;
  let sCash: string;

  const day = localDate(2);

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

    await prisma.settlement.deleteMany();
    await prisma.bookingPayment.deleteMany();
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
      'E2E Tarjeta Norte',
      `e2e-card-norte-${Date.now()}`,
      owner1.userId,
    );
    e2 = await createEstablishment(
      admin.token,
      'E2E Tarjeta Sur',
      `e2e-card-sur-${Date.now()}`,
      owner2.userId,
    );
    await addStaff(owner1.token, e1.id, staff1.userId);

    s100 = await createSpace(e1.id, `s100-${Date.now()}`, 'Cancha 100', 100_000n);
    sCash = await createSpace(e1.id, `scash-${Date.now()}`, 'Cancha 25', 25_000n);
  });

  afterAll(async () => {
    await app.close();
  });

  it('una reserva con tarjeta nace como hold y no como reserva confirmada', async () => {
    const created = await createOwnBooking(playerA.token, s100, slotAt(day, 9)).expect(201);

    expect(created.body.status).toBe('pending_payment');
    expect(typeof created.body.expiresAt).toBe('string');

    const minutes =
      (new Date(created.body.expiresAt as string).getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(5);
    expect(minutes).toBeLessThanOrEqual(8);

    const stored = await prisma.booking.findUniqueOrThrow({
      where: { id: created.body.id as string },
      select: { status: true, expiresAt: true },
    });
    expect(stored.status).toBe('pending_payment');
    expect(stored.expiresAt).not.toBeNull();
  });

  it('inicia el pago y devuelve el desglose del contrato: 100.000 -> 106.827', async () => {
    const created = await createOwnBooking(playerA.token, s100, slotAt(day, 10)).expect(201);

    const started = await startCardPayment(playerA.token, created.body.id as string).expect(201);

    expect(started.body).toMatchObject({
      status: 'pending',
      currency: 'COP',
      bookingAmountMinor: '100000',
      platformFeeMinor: '2650',
      totalMinor: '106827',
      internationalCardsAllowed: true,
    });
    // 2,64 % del total + 690, con IVA del 19 %: 4.177,18.
    expect(started.body.gatewayFeeEstimatedMinor).toBe('4177');
    expect(started.body.checkout.sessionId).toBe(
      `mock-${started.body.reference as string}`,
    );
    expect(started.body.checkout.testMode).toBe(true);
  });

  it('repetir el inicio devuelve la misma sesión y no crea otro cobro', async () => {
    const created = await createOwnBooking(playerA.token, s100, slotAt(day, 11)).expect(201);
    const bookingId = created.body.id as string;

    const [first, second] = await Promise.all([
      startCardPayment(playerA.token, bookingId).expect(201),
      startCardPayment(playerA.token, bookingId).expect(201),
    ]);

    expect(second.body.paymentId).toBe(first.body.paymentId);
    expect(second.body.checkout.sessionId).toBe(first.body.checkout.sessionId);
    expect(
      await prisma.bookingPayment.count({ where: { bookingId } }),
    ).toBe(1);
  });

  it('no inicia tarjeta para una reserva pagada en efectivo', async () => {
    const cash = await createOwnBooking(
      playerA.token,
      sCash,
      slotAt(day, 12),
      PaymentMethod.cash,
    ).expect(201);
    expect(cash.body.status).toBe('confirmed');

    const attempted = await startCardPayment(playerA.token, cash.body.id as string).expect(409);
    expect(attempted.body.code).toBe('CARD_PAYMENT_NOT_APPLICABLE');
  });

  it('un hold vencido no se puede pagar', async () => {
    const created = await createOwnBooking(playerA.token, s100, slotAt(day, 13)).expect(201);
    await prisma.booking.update({
      where: { id: created.body.id as string },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const attempted = await startCardPayment(playerA.token, created.body.id as string).expect(409);
    expect(attempted.body.code).toBe('BOOKING_HOLD_EXPIRED');
  });

  it('rechaza una confirmación con firma inválida', async () => {
    const created = await createOwnBooking(playerA.token, s100, slotAt(day, 14)).expect(201);
    const started = await startCardPayment(playerA.token, created.body.id as string).expect(201);

    const forged = confirmation(started.body.reference as string, {
      x_signature: 'deadbeef',
    });
    const response = await request(server())
      .post('/api/v1/webhooks/davipay')
      .send(forged)
      .expect(400);
    expect(response.body.code).toBe('INVALID_GATEWAY_SIGNATURE');

    const stored = await prisma.booking.findUniqueOrThrow({
      where: { id: created.body.id as string },
      select: { status: true },
    });
    expect(stored.status).toBe('pending_payment');

    const payment = await prisma.bookingPayment.findFirstOrThrow({
      where: { reference: started.body.reference as string },
      select: { status: true },
    });
    expect(payment.status).toBe('pending');
  });

  it('la confirmación aceptada marca el pago y confirma la reserva', async () => {
    const created = await createOwnBooking(playerA.token, s100, slotAt(day, 15)).expect(201);
    const started = await startCardPayment(playerA.token, created.body.id as string).expect(201);
    const reference = started.body.reference as string;

    const response = await request(server())
      .post('/api/v1/webhooks/davipay')
      .send(confirmation(reference))
      .expect(200);

    expect(response.body).toMatchObject({
      reference,
      paymentStatus: 'paid',
      bookingStatus: 'confirmed',
      alreadyProcessed: false,
    });

    const stored = await prisma.booking.findUniqueOrThrow({
      where: { id: created.body.id as string },
      select: { status: true, startsAt: true },
    });
    expect(stored.status).toBe('confirmed');
    const ownDetail = await bearer(
      request(server()).get(`/api/v1/me/bookings/${created.body.id}`), playerA.token,
    ).expect(200);
    expect(ownDetail.body.paymentStatus).toBe('paid');
    expect(ownDetail.body.status).toBe('confirmed');
    expect(ownDetail.body).not.toHaveProperty('cardPayments');


    // La confirmación firmada programa los recordatorios del cliente: sin esto
    // la reserva pagada con tarjeta existía y nadie avisaba al jugador.
    const reminderRows = await prisma.bookingReminder.findMany({
      where: { bookingId: created.body.id as string },
      select: { kind: true, playerId: true, status: true, scheduledAt: true },
      orderBy: { scheduledAt: 'asc' },
    });
    expect(reminderRows.map((row) => row.kind)).toEqual(['h3', 'h1', 'start']);
    expect(reminderRows.every((row) => row.playerId === playerA.userId)).toBe(true);
    expect(reminderRows.every((row) => row.status === 'pending')).toBe(true);
    expect(
      reminderRows.map((row) => row.scheduledAt.getTime()),
    ).toEqual([
      stored.startsAt.getTime() - 3 * 60 * 60_000,
      stored.startsAt.getTime() - 60 * 60_000,
      stored.startsAt.getTime(),
    ]);

    const payment = await prisma.bookingPayment.findFirstOrThrow({
      where: { reference },
      select: {
        status: true,
        providerTransactionId: true,
        approvedAt: true,
        totalMinor: true,
        platformFeeMinor: true,
        bookingAmountMinor: true,
      },
    });
    expect(payment.status).toBe('paid');
    expect(payment.providerTransactionId).toBe(`tx-${reference}`);
    expect(payment.approvedAt).not.toBeNull();
    expect(payment.totalMinor).toBe(106_827n);
    expect(payment.platformFeeMinor).toBe(2_650n);
    expect(payment.bookingAmountMinor).toBe(100_000n);
  });

  it('una confirmación repetida no se procesa dos veces', async () => {
    const created = await createOwnBooking(playerA.token, s100, slotAt(day, 16)).expect(201);
    const started = await startCardPayment(playerA.token, created.body.id as string).expect(201);
    const reference = started.body.reference as string;
    const payload = confirmation(reference);

    await request(server()).post('/api/v1/webhooks/davipay').send(payload).expect(200);
    const replay = await request(server())
      .post('/api/v1/webhooks/davipay')
      .send(payload)
      .expect(200);

    expect(replay.body).toMatchObject({
      reference,
      paymentStatus: 'paid',
      alreadyProcessed: true,
    });
    expect(await prisma.bookingPayment.count({ where: { reference } })).toBe(1);
  });

  it('el pago de una reserva cancelada no la revive y queda como paid_unmatched', async () => {
    const created = await createOwnBooking(playerA.token, s100, slotAt(day, 17)).expect(201);
    const bookingId = created.body.id as string;
    const started = await startCardPayment(playerA.token, bookingId).expect(201);

    await bearer(
      request(server()).post(`/api/v1/me/bookings/${bookingId}/cancel`),
      playerA.token,
    ).expect(200);

    const response = await request(server())
      .post('/api/v1/webhooks/davipay')
      .send(confirmation(started.body.reference as string))
      .expect(200);

    expect(response.body).toMatchObject({
      paymentStatus: 'paid_unmatched',
      bookingStatus: 'cancelled',
    });

    const booking = await prisma.booking.findUniqueOrThrow({
      where: { id: bookingId },
      select: { status: true },
    });
    expect(booking.status).toBe('cancelled');
  });

  it('el pago de un hold vencido tampoco revive la reserva', async () => {
    const created = await createOwnBooking(playerA.token, s100, slotAt(day, 18)).expect(201);
    const bookingId = created.body.id as string;
    const started = await startCardPayment(playerA.token, bookingId).expect(201);

    await prisma.booking.update({
      where: { id: bookingId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const response = await request(server())
      .post('/api/v1/webhooks/davipay')
      .send(confirmation(started.body.reference as string))
      .expect(200);

    expect(response.body.paymentStatus).toBe('paid_unmatched');
    expect(response.body.bookingStatus).toBe('pending_payment');

    const booking = await prisma.booking.findUniqueOrThrow({
      where: { id: bookingId },
      select: { status: true },
    });
    expect(booking.status).not.toBe('confirmed');
  });

  it('el libro expone el desglose y no guarda ni devuelve datos de tarjeta', async () => {
    const response = await bearer(
      request(server())
        .get(`/api/v1/establishments/${e1.id}/card-payments`)
        .query({ status: 'paid' }),
      owner1.token,
    ).expect(200);

    const entries = response.body.entries as CardPaymentEntry[];
    expect(entries.length).toBeGreaterThan(0);

    for (const entry of entries) {
      expect(entry.totalMinor).toBe('106827');
      expect(entry.platformFeeMinor).toBe('2650');
      expect(entry.bookingAmountMinor).toBe('100000');
      expect(entry.gatewayFeeEstimatedMinor).toBe('4177');

      const keys = Object.keys(entry).join(',');
      expect(keys).not.toMatch(/pan|card|cvc|cvv|expiry|expiration|security/i);
    }

    const unmatched = await bearer(
      request(server())
        .get(`/api/v1/establishments/${e1.id}/card-payments`)
        .query({ status: 'paid_unmatched' }),
      owner1.token,
    ).expect(200);
    expect((unmatched.body.entries as CardPaymentEntry[]).length).toBe(2);
    expect(unmatched.body.totals.unmatchedMinor).toBe('200000');

    // Nada de lo almacenado puede parecerse a un número de tarjeta: la tabla ni
    // siquiera tiene columnas para eso.
    const columns = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'booking_payments'
    `;
    const columnNames = columns.map((column) => column.column_name).join(',');
    expect(columnNames).not.toMatch(/pan|card_number|cvc|cvv|expiry|security_code/i);
  });

  it('agrupa los pagos en una liquidación y la marca pagada con fecha y referencia', async () => {
    const ledger = await bearer(
      request(server()).get(`/api/v1/establishments/${e1.id}/card-payments`),
      admin.token,
    ).expect(200);

    const pending = (ledger.body.entries as CardPaymentEntry[]).filter(
      (entry) => entry.status === 'paid' && entry.settlement === null,
    );
    const expectedMinor = pending
      .reduce((sum, entry) => sum + BigInt(entry.bookingAmountMinor), 0n)
      .toString();
    expect(pending.length).toBeGreaterThan(0);

    const created = await bearer(
      request(server()).post(`/api/v1/establishments/${e1.id}/settlements`).send({}),
      admin.token,
    ).expect(201);

    expect(created.body.status).toBe('pending');
    expect(created.body.amountMinor).toBe(expectedMinor);
    expect(created.body.paymentCount).toBe(pending.length);

    const paid = await bearer(
      request(server())
        .patch(`/api/v1/establishments/${e1.id}/settlements/${created.body.id as string}`)
        .send({ reference: 'TRF-2026-000123', paidAt: new Date().toISOString() }),
      admin.token,
    ).expect(200);

    expect(paid.body.status).toBe('paid');
    expect(paid.body.reference).toBe('TRF-2026-000123');
    expect(typeof paid.body.paidAt).toBe('string');

    const listed = await bearer(
      request(server()).get(`/api/v1/establishments/${e1.id}/settlements`),
      owner1.token,
    ).expect(200);
    expect(listed.body).toHaveLength(1);
    expect(listed.body[0]).toMatchObject({
      status: 'paid',
      reference: 'TRF-2026-000123',
      amountMinor: expectedMinor,
    });

    const totals = await bearer(
      request(server()).get(`/api/v1/establishments/${e1.id}/card-payments`),
      owner1.token,
    ).expect(200);
    expect(totals.body.totals.pendingMinor).toBe('0');
    expect(totals.body.totals.settledMinor).toBe('0');
    expect(totals.body.totals.paidOutMinor).toBe(expectedMinor);
  });

  it('la sede no puede liquidar: solo la plataforma', async () => {
    const response = await bearer(
      request(server()).post(`/api/v1/establishments/${e1.id}/settlements`).send({}),
      owner1.token,
    ).expect(403);
    expect(response.body.code).toBe('PERMISSION_DENIED');
  });

  it('el staff inicia el pago de una reserva de su sede y otra sede responde 404', async () => {
    const created = await bearer(
      request(server())
        .post(`/api/v1/establishments/${e1.id}/bookings`)
        .send({
          spaceId: s100,
          playerId: playerA.userId,
          paymentMethod: PaymentMethod.card,
          ...slotAt(day, 19),
        }),
      staff1.token,
    ).expect(201);

    const bookingId = created.body.id as string;
    const started = await startCardPayment(
      staff1.token,
      bookingId,
      `/api/v1/establishments/${e1.id}/bookings`,
    ).expect(201);
    expect(started.body.totalMinor).toBe('106827');

    const foreign = await bearer(
      request(server())
        .post(`/api/v1/establishments/${e2.id}/bookings/${bookingId}/card-payment`)
        .send({}),
      owner2.token,
    ).expect(404);
    expect(foreign.body.code).toBe('BOOKING_NOT_FOUND');
  });
});
