import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { BookingStatus, PaymentMethod } from '@prisma/client';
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
import { buildE2eRegisterBody } from './support/e2e-register-body';

jest.setTimeout(90_000);

/**
 * Reserva extendida de punta a punta: alta de sede, cancha, grilla semanal y
 * reserva con inicio y fin elegidos (15:00–17:00) sobre dos franjas
 * consecutivas.
 *
 * Cubre lo que el contrato exige: fin posterior al inicio, grilla y días
 * habilitados, sin cruce entre reservas, precio calculado por el servidor,
 * duración exacta sin recorte y pago por transferencia con llave (solo
 * transferencia la recibe).
 */

const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'frase-segura-2026';
const TIMEZONE = 'America/Bogota';
const TRANSFER_KEY = 'llave-transferencia-extendida-2026';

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

interface TestUser {
  userId: string;
  email: string;
  token: string;
}

interface OnboardingResponse {
  id: string;
  slug: string;
  defaultSpace: { id: string };
}

interface AvailabilitySlot {
  startsAt: string;
  endsAt: string;
  priceMinor: string;
  currency: string;
  available: boolean;
}

interface AvailabilityBody {
  date: string;
  timezone: string;
  currency: string;
  spaceId: string;
  slots: AvailabilitySlot[];
}

interface BookingBody {
  id: string;
  publicCode: string;
  spaceId: string;
  startsAt: string;
  endsAt: string;
  status: BookingStatus;
  paymentMethod: PaymentMethod;
  totalMinor: string;
  currency: string;
  expiresAt: string | null;
}

const WEEK_HOURS = Array.from({ length: 7 }, (_, dayOfWeek) => ({
  dayOfWeek,
  opensAtMinutes: 8 * 60,
  closesAtMinutes: 22 * 60,
}));

let app: INestApplication;
let prisma: PrismaService;
let ipCounter = 700;

function server() {
  return app.getHttpServer();
}

function nextIp(): string {
  ipCounter += 1;
  return `10.71.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

async function registerUser(label: string): Promise<TestUser> {
  const ip = nextIp();
  const email = `e2e-extended-${label}-${Date.now()}-${ipCounter}@example.com`;

  const registered = await request(server())
    .post('/api/v1/auth/register')
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', ip)
    .send(buildE2eRegisterBody(email, PASSWORD, label))
    .expect(201);

  await request(server())
    .post('/api/v1/auth/verify-email')
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', ip)
    .send({ token: registered.body.dev.verificationToken as string })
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

function bearer(builder: request.Test, token: string): request.Test {
  return builder.set('Authorization', `Bearer ${token}`).set('Origin', ORIGIN);
}

/** Local calendar day (`YYYY-MM-DD`) in the establishment timezone. */
function localDate(offsetDays: number): string {
  const instant = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

function at(date: string, hour: number, minute = 0): string {
  return wallClockToUtc(date, hour * 60 + minute, TIMEZONE).instant.toISOString();
}

async function onboardEstablishment(
  owner: TestUser,
  slug: string,
  transferKey: string,
): Promise<OnboardingResponse> {
  const response = await bearer(
    request(server()).post('/api/v1/me/establishments'),
    owner.token,
  )
    .send({
      name: `E2E Extendida ${slug}`,
      slug,
      address: 'Calle 100 #10-20',
      city: 'Bogotá',
      contactEmail: 'contacto@sede-e2e.example',
      contactPhone: '+57 601 555 0101',
      sport: 'futbol',
      transferKey,
      timezone: TIMEZONE,
      currency: 'COP',
    })
    .expect(201);

  return response.body as OnboardingResponse;
}

async function createCourt(
  owner: TestUser,
  establishmentId: string,
  slug: string,
): Promise<string> {
  const response = await bearer(
    request(server()).post(`/api/v1/establishments/${establishmentId}/spaces`),
    owner.token,
  )
    .send({
      name: 'Cancha Extendida',
      slug,
      sport: 'futbol',
      slotMinutes: 60,
      bufferMinutes: 0,
      basePriceMinor: 25_000,
    })
    .expect(201);

  return response.body.id as string;
}

async function replaceGrid(
  owner: TestUser,
  establishmentId: string,
  spaceId: string,
): Promise<void> {
  await bearer(
    request(server()).put(
      `/api/v1/establishments/${establishmentId}/spaces/${spaceId}/operating-hours`,
    ),
    owner.token,
  )
    .send({ hours: WEEK_HOURS })
    .expect(200);
}

async function availability(
  owner: TestUser,
  establishmentId: string,
  spaceId: string,
  date: string,
): Promise<AvailabilityBody> {
  const response = await bearer(
    request(server()).get(
      `/api/v1/establishments/${establishmentId}/spaces/${spaceId}/availability`,
    ),
    owner.token,
  )
    .query({ date })
    .expect(200);

  return response.body as AvailabilityBody;
}

function bookOwn(
  token: string,
  spaceId: string,
  startsAt: string,
  endsAt: string,
  paymentMethod: PaymentMethod = PaymentMethod.transfer,
): request.Test {
  return bearer(request(server()).post('/api/v1/bookings'), token).send({
    spaceId,
    paymentMethod,
    startsAt,
    endsAt,
  });
}

describe('Reserva extendida: cancha, grilla e inicio/fin elegidos (e2e)', () => {
  let owner: TestUser;
  let player: TestUser;
  let establishment: OnboardingResponse;
  let establishmentWithoutKey: OnboardingResponse;
  let spaceId: string;
  let keylessSpaceId: string;

  const bookingDay = localDate(3);
  const closedDay = localDate(4);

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

    owner = await registerUser('owner');
    player = await registerUser('player');

    const suffix = `${Date.now()}`;
    establishment = await onboardEstablishment(
      owner,
      `e2e-extendida-${suffix}`,
      TRANSFER_KEY,
    );
    // El fixture necesita varias sedes y canchas: las sedes de prueba usan un
    // plan pago para no chocar con el límite gratuito de la cuenta.
    await prisma.establishment.update({
      where: { id: establishment.id },
      data: { planId: 'premium' },
    });
    establishmentWithoutKey = await onboardEstablishment(
      owner,
      `e2e-extendida-sin-llave-${suffix}`,
      TRANSFER_KEY,
    );
    await prisma.establishment.update({
      where: { id: establishmentWithoutKey.id },
      data: { planId: 'premium' },
    });

    // El alta exige la llave; el fixture la limpia para reproducir una sede
    // anterior sin transferencias configuradas.
    await prisma.establishment.update({
      where: { id: establishmentWithoutKey.id },
      data: { transferKey: null },
    });

    spaceId = await createCourt(owner, establishment.id, `extendida-${suffix}`);
    keylessSpaceId = await createCourt(
      owner,
      establishmentWithoutKey.id,
      `sin-llave-${suffix}`,
    );

    await replaceGrid(owner, establishment.id, spaceId);
    await replaceGrid(owner, establishmentWithoutKey.id, keylessSpaceId);

    // Día no habilitado: excepción de cierre sobre la grilla semanal.
    await bearer(
      request(server()).put(
        `/api/v1/establishments/${establishment.id}/spaces/${spaceId}/schedule-exceptions/${closedDay}`,
      ),
      owner.token,
    )
      .send({ isClosed: true, reason: 'Mantenimiento' })
      .expect(200);
  });

  afterAll(async () => {
    await app.close();
  });

  it('la grilla semanal genera franjas de una hora para el día habilitado', async () => {
    const body = await availability(
      owner,
      establishment.id,
      spaceId,
      bookingDay,
    );

    expect(body.timezone).toBe(TIMEZONE);
    expect(body.slots).toHaveLength(14);
    expect(body.slots[0].startsAt).toBe(at(bookingDay, 8));
    expect(body.slots.at(-1)?.endsAt).toBe(at(bookingDay, 22));
    expect(body.slots.every((slot) => slot.priceMinor === '25000')).toBe(true);
  });

  it('crea la reserva 15:00–17:00 sumando el precio y conservando la duración', async () => {
    const created = await bookOwn(
      player.token,
      spaceId,
      at(bookingDay, 15),
      at(bookingDay, 17),
    ).expect(201);

    const body = created.body as BookingBody;
    expect(body.startsAt).toBe(at(bookingDay, 15));
    expect(body.endsAt).toBe(at(bookingDay, 17));
    // Dos franjas de 25.000: el servidor suma, el cliente no envía importe.
    expect(body.totalMinor).toBe('50000');
    expect(body.currency).toBe('COP');
    expect(body.paymentMethod).toBe(PaymentMethod.transfer);
    expect(body.status).toBe(BookingStatus.confirmed);

    const stored = await prisma.booking.findUniqueOrThrow({
      where: { id: body.id },
      select: {
        startsAt: true,
        endsAt: true,
        totalMinor: true,
        transferKeySnapshot: true,
      },
    });

    expect(stored.endsAt.getTime() - stored.startsAt.getTime()).toBe(
      120 * 60_000,
    );
    expect(stored.totalMinor).toBe(50_000n);
    expect(stored.transferKeySnapshot).toBe(TRANSFER_KEY);
  });

  it('retira de la disponibilidad todas las franjas cubiertas por la reserva', async () => {
    const body = await availability(
      owner,
      establishment.id,
      spaceId,
      bookingDay,
    );

    // La grilla informa solo franjas libres: 14 generadas menos las dos que
    // cubre la reserva extendida.
    expect(body.slots).toHaveLength(12);
    const starts = body.slots.map((slot) => slot.startsAt);
    expect(starts).toContain(at(bookingDay, 14));
    expect(starts).not.toContain(at(bookingDay, 15));
    expect(starts).not.toContain(at(bookingDay, 16));
    expect(starts).toContain(at(bookingDay, 17));
  });

  it('no permite cruzar reservas y sugiere alternativas fuera del rango pedido', async () => {
    const overlap = await bookOwn(
      owner.token,
      spaceId,
      at(bookingDay, 16),
      at(bookingDay, 18),
    ).expect(409);

    expect(overlap.body.code).toBe('SLOT_TAKEN');
    const alternatives = overlap.body.details.alternatives as Array<{
      startsAt: string;
      endsAt: string;
    }>;
    expect(alternatives.length).toBeGreaterThan(0);
    expect(
      alternatives.some(
        (alternative) =>
          alternative.startsAt < at(bookingDay, 17) &&
          alternative.endsAt > at(bookingDay, 15),
      ),
    ).toBe(false);
  });

  it('rechaza un fin que no es posterior y un rango fuera de la grilla', async () => {
    const reversed = await bookOwn(
      player.token,
      spaceId,
      at(bookingDay, 17),
      at(bookingDay, 15),
    ).expect(400);
    expect(reversed.body.code).toBe('VALIDATION_ERROR');
    expect(reversed.body.details).toEqual([
      { field: 'endsAt', constraints: ['isAfterStartsAt'] },
    ]);

    const offGrid = await bookOwn(
      player.token,
      spaceId,
      at(bookingDay, 18, 30),
      at(bookingDay, 19, 30),
    ).expect(400);
    expect(offGrid.body.details).toEqual([
      { field: 'startsAt', constraints: ['isGeneratedSlot'] },
    ]);

    // El fin debe caer en el borde de una franja: media franja no tiene precio.
    const partial = await bookOwn(
      player.token,
      spaceId,
      at(bookingDay, 18),
      at(bookingDay, 19, 30),
    ).expect(400);
    expect(partial.body.details).toEqual([
      { field: 'startsAt', constraints: ['isGeneratedSlot'] },
    ]);
  });

  it('rechaza una reserva en un día no habilitado', async () => {
    const closed = await bookOwn(
      player.token,
      spaceId,
      at(closedDay, 15),
      at(closedDay, 17),
    ).expect(400);

    expect(closed.body.details).toEqual([
      { field: 'startsAt', constraints: ['isGeneratedSlot'] },
    ]);
  });

  it('el establecimiento también crea reservas extendidas para un jugador', async () => {
    const created = await bearer(
      request(server()).post(
        `/api/v1/establishments/${establishment.id}/bookings`,
      ),
      owner.token,
    )
      .send({
        spaceId,
        playerId: player.userId,
        paymentMethod: PaymentMethod.cash,
        startsAt: at(bookingDay, 18),
        endsAt: at(bookingDay, 20),
      })
      .expect(201);

    expect(created.body.totalMinor).toBe('50000');
    expect(created.body.startsAt).toBe(at(bookingDay, 18));
    expect(created.body.endsAt).toBe(at(bookingDay, 20));
  });

  it('exige la llave de transferencia y la entrega solo a la reserva por transferencia', async () => {
    const withoutKey = await bookOwn(
      player.token,
      keylessSpaceId,
      at(bookingDay, 9),
      at(bookingDay, 11),
      PaymentMethod.transfer,
    ).expect(422);
    expect(withoutKey.body.code).toBe('TRANSFER_KEY_REQUIRED');

    const cash = await bookOwn(
      player.token,
      keylessSpaceId,
      at(bookingDay, 11),
      at(bookingDay, 12),
      PaymentMethod.cash,
    ).expect(201);
    expect(
      (
        await prisma.booking.findUniqueOrThrow({
          where: { id: cash.body.id as string },
          select: { transferKeySnapshot: true },
        })
      ).transferKeySnapshot,
    ).toBeNull();

    // El hold pending_payment es el único estado que entrega la llave; la
    // reserva creada por la API ya quedó confirmada, así que el fixture la
    // devuelve al estado de pago pendiente sin tocar el snapshot.
    const transferBooking = await prisma.booking.findFirstOrThrow({
      where: {
        spaceId,
        paymentMethod: PaymentMethod.transfer,
        status: BookingStatus.confirmed,
      },
      select: { id: true, playerId: true },
    });
    expect(transferBooking.playerId).toBe(player.userId);

    await prisma.booking.update({
      where: { id: transferBooking.id },
      data: {
        status: BookingStatus.pending_payment,
        expiresAt: new Date(Date.now() + 30 * 60_000),
      },
    });

    const instructions = await bearer(
      request(server()).get(
        `/api/v1/me/bookings/${transferBooking.id}/transfer-instructions`,
      ),
      player.token,
    ).expect(200);
    expect(instructions.body.transferKey).toBe(TRANSFER_KEY);

    const cashBooking = await prisma.booking.findFirstOrThrow({
      where: {
        spaceId: keylessSpaceId,
        paymentMethod: PaymentMethod.cash,
      },
      select: { id: true },
    });
    await prisma.booking.update({
      where: { id: cashBooking.id },
      data: {
        status: BookingStatus.pending_payment,
        expiresAt: new Date(Date.now() + 30 * 60_000),
      },
    });

    const cashInstructions = await bearer(
      request(server()).get(
        `/api/v1/me/bookings/${cashBooking.id}/transfer-instructions`,
      ),
      player.token,
    ).expect(409);
    expect(cashInstructions.body.code).toBe('PAYMENT_METHOD_NOT_TRANSFER');
  });
});
