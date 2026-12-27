import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  BookingStatus,
  EstablishmentStatus,
  GroupScope,
  MembershipStatus,
  PaymentMethod,
  SpaceStatus,
} from '@prisma/client';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { sign } from 'jsonwebtoken';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { AppConfigService } from '@/config/app-config.service';
import {
  AUTHORIZATION_SERVICE,
  PLAN_KIND,
  type AuthorizationService,
  type QueryPlan,
} from '@/common/authz/authorization.types';
import { provisionEstablishmentGroups } from '@/common/authz/establishment-groups';
import { wallClockToUtc } from '@/common/time/zoned-time';
import { MailerService } from '@/modules/auth/services/mailer.service';
import { PrismaService } from '@/prisma/prisma.service';

jest.setTimeout(120_000);

/**
 * CU-17tj301jmkp/q/r/t/u, jmm8 — códigos de descuento y promociones
 * (integración HTTP contra PostgreSQL real, no dobles de Prisma).
 *
 * Corre sobre el entorno efímero de `scripts/cu-test-env.sh` (esquema
 * `cu_promos`), que aplica `prisma migrate deploy` sobre un esquema vacío: la
 * suite también comprueba que esa migración quedó limpia y que los índices que
 * sostienen el "un solo uso" existen en la base.
 *
 * El foco es lo que los tests unitarios no pueden probar: dos altas
 * concurrentes con el MISMO código en franjas distintas se serializan en la
 * fila del código (UPDATE condicional dentro de la transacción), exactamente
 * una reserva queda descontada 100000→90000, la otra no existe y el código
 * queda reclamado una sola vez.
 */

const ORIGIN = 'http://localhost:5173';
const TIMEZONE = 'America/Bogota';
const BASE_PRICE_MINOR = '100000';
const DISCOUNTED_TOTAL_MINOR = '90000';
const DISCOUNT_MINOR = '10000';

interface FixtureUser {
  id: string;
  email: string;
  token: string;
}

interface BookingBody {
  id: string;
  publicCode: string;
  establishmentId: string;
  spaceId: string;
  playerId: string;
  status: BookingStatus;
  paymentMethod: PaymentMethod;
  startsAt: string;
  endsAt: string;
  totalMinor: string;
  discountMinor: string;
  discountPercent: number | null;
  discountCode: string | null;
  expiresAt: string | null;
}

interface DiscountCodeBody {
  id: string;
  establishmentId: string;
  code: string;
  percentage: number;
  active: boolean;
  usedAt: string | null;
  usedByBookingId: string | null;
}

interface PromotionBody {
  id: string;
  name: string;
  discountCode: { id: string; code: string; percentage: number } | null;
  space: { id: string; slug: string } | null;
}

/**
 * PDP determinista: reutiliza los permisos que el middleware resolvió desde
 * los grupos reales en la base y solo evalúa el alcance (platform /
 * establishment / own). Es el mismo doble que usan las suites de bookings y
 * spaces; la política Cerbos real se cubre aparte con E2E_REAL_CERBOS=1.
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

/** Sin SMTP en el worker: la creación de la reserva no debe intentar correo. */
const mailerDouble = {
  async sendVerificationEmail(): Promise<void> {},
  async sendPasswordResetEmail(): Promise<void> {},
  async sendBookingCreatedEmail(): Promise<void> {},
  async sendBookingCancelledEmail(): Promise<void> {},
  async sendBookingPaymentReminderEmail(): Promise<void> {},
};

let app: INestApplication;
let prisma: PrismaService;
let e1: { id: string; slug: string };
let e2: { id: string; slug: string };
let spaceE1: string;
let spaceE2: string;

const users: Partial<Record<'playerA' | 'staffE1' | 'ownerE1' | 'ownerE2', FixtureUser>> = {};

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
  principal: keyof typeof users | 'anon',
): request.Test {
  if (principal === 'anon') return requestBuilder.set('Origin', ORIGIN);
  const user = users[principal];
  if (!user) throw new Error(`Falta el fixture ${principal}`);
  return requestBuilder
    .set('Authorization', `Bearer ${user.token}`)
    .set('Origin', ORIGIN);
}

async function createUser(
  label: string,
  suffix: string,
  playerGroupId: string,
): Promise<FixtureUser> {
  const user = await prisma.user.create({
    data: { email: `promos-${label}-${suffix}@example.test` },
    select: { id: true, email: true },
  });
  await prisma.userGlobalGroup.create({
    data: { userId: user.id, groupId: playerGroupId, groupScope: GroupScope.global },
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
            amountMinor: BigInt(BASE_PRICE_MINOR),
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

/** Franja futura de 60 minutos en hora local de la sede. */
function slot(startsAtMinutes: number): { startsAt: string; endsAt: string } {
  const date = localDate(30);
  return {
    startsAt: wallClockToUtc(date, startsAtMinutes, TIMEZONE).instant.toISOString(),
    endsAt: wallClockToUtc(date, startsAtMinutes + 60, TIMEZONE).instant.toISOString(),
  };
}

function discountCodesPath(establishmentId: string): string {
  return `/api/v1/establishments/${establishmentId}/discount-codes`;
}

function promotionsPath(establishmentId: string): string {
  return `/api/v1/establishments/${establishmentId}/promotions`;
}

interface CreateCodeOptions {
  code: string;
  percentage?: number;
  validFrom?: string;
  validUntil?: string;
}

async function createCode(
  establishmentId: string,
  options: CreateCodeOptions,
): Promise<DiscountCodeBody> {
  const response = await auth(
    request(server()).post(discountCodesPath(establishmentId)).send({
      code: options.code,
      percentage: options.percentage ?? 10,
      validFrom: options.validFrom ?? new Date(Date.now() - 3_600_000).toISOString(),
      validUntil: options.validUntil ?? new Date(Date.now() + 30 * 86_400_000).toISOString(),
    }),
    'ownerE1',
  ).expect(201);
  return response.body as DiscountCodeBody;
}

function bookingRequest(
  body: Record<string, unknown>,
  idempotencyKey?: string,
): request.Test {
  const builder = auth(
    request(server()).post('/api/v1/bookings').send(body),
    'playerA',
  );
  return idempotencyKey
    ? builder.set('Idempotency-Key', idempotencyKey)
    : builder;
}

function expectProblem(response: request.Response, status: number, code: string): void {
  expect(response.status).toBe(status);
  expect(response.body.code).toBe(code);
}

describe('Descuentos y promociones (integración PostgreSQL, CU-17tj301jmkp/q/r/t/u, jmm8)', () => {
  beforeAll(async () => {
    const builder = Test.createTestingModule({ imports: [AppModule] });

    if (process.env.E2E_REAL_CERBOS !== '1') {
      builder.overrideProvider(AUTHORIZATION_SERVICE).useValue(scopedPdp());
    }
    builder.overrideProvider(MailerService).useValue(mailerDouble);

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
        name: 'Promos Norte',
        slug: `promos-norte-${suffix}`,
        timezone: TIMEZONE,
        currency: 'COP',
        status: EstablishmentStatus.active,
      },
      select: { id: true, slug: true },
    });
    const e2Row = await prisma.establishment.create({
      data: {
        name: 'Promos Sur',
        slug: `promos-sur-${suffix}`,
        timezone: TIMEZONE,
        currency: 'COP',
        status: EstablishmentStatus.active,
      },
      select: { id: true, slug: true },
    });
    e1 = e1Row;
    e2 = e2Row;

    await prisma.$transaction(async (tx) => {
      await provisionEstablishmentGroups(tx, e1.id);
      await provisionEstablishmentGroups(tx, e2.id);
    });

    users.playerA = await createUser('player', suffix, playerGroup.id);
    users.staffE1 = await createUser('staff', suffix, playerGroup.id);
    users.ownerE1 = await createUser('owner1', suffix, playerGroup.id);
    users.ownerE2 = await createUser('owner2', suffix, playerGroup.id);

    await addMembership(users.staffE1.id, e1.id, 'staff');
    await addMembership(users.ownerE1.id, e1.id, 'owner');
    await addMembership(users.ownerE2.id, e2.id, 'owner');

    spaceE1 = await createSpace(e1.id, 'cancha-1', 'Cancha 1');
    spaceE2 = await createSpace(e2.id, 'cancha-2', 'Cancha 2');
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.establishment.deleteMany({
        where: { id: { in: [e1?.id, e2?.id].filter(Boolean) as string[] } },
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

  describe('migración limpia sobre esquema vacío', () => {
    it('aplica todas las migraciones, sin fallos ni rollbacks pendientes', async () => {
      const applied = await prisma.$queryRaw<
        Array<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>
      >`SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations"`;

      expect(applied.length).toBeGreaterThanOrEqual(27);
      expect(applied.filter((row) => !row.finished_at || row.rolled_back_at)).toEqual([]);
      expect(applied.map((row) => row.migration_name)).toContain(
        '20261213121000_discount_codes_and_promotions',
      );
    });

    it('deja los índices que sostienen el código único por sede y el uso único', async () => {
      const indexes = await prisma.$queryRaw<Array<{ indexname: string }>>`
        SELECT indexname FROM pg_indexes
         WHERE schemaname = current_schema()
           AND tablename IN ('discount_codes', 'promotions')
      `;
      const names = indexes.map((row) => row.indexname);

      expect(names).toEqual(
        expect.arrayContaining([
          'discount_codes_establishment_id_code_key',
          'discount_codes_booking_id_key',
          'promotions_establishment_id_name_key',
        ]),
      );
    });
  });

  describe('CU-17tj301jmkp — solo el dueño de la sede crea el código', () => {
    it('el dueño crea el código normalizado y con su vigencia', async () => {
      const validFrom = new Date(Date.now() - 60_000).toISOString();
      const validUntil = new Date(Date.now() + 10 * 86_400_000).toISOString();

      const response = await auth(
        request(server()).post(discountCodesPath(e1.id)).send({
          code: '  verano10 ',
          percentage: 10,
          validFrom,
          validUntil,
        }),
        'ownerE1',
      ).expect(201);

      expect(response.body).toEqual(
        expect.objectContaining({
          establishmentId: e1.id,
          code: 'VERANO10',
          percentage: 10,
          active: true,
          usedAt: null,
          usedByBookingId: null,
        }),
      );
      expect(response.body.validFrom).toBe(validFrom);
      expect(response.body.validUntil).toBe(validUntil);
    });

    it.each(['staffE1', 'playerA'] as const)(
      'rechaza a %s con 403 (sin price:manage)',
      async (principal) => {
        const response = await auth(
          request(server()).post(discountCodesPath(e1.id)).send({
            code: 'NOAUTORIZADO',
            percentage: 10,
            validFrom: new Date(Date.now() - 60_000).toISOString(),
            validUntil: new Date(Date.now() + 86_400_000).toISOString(),
          }),
          principal,
        );
        expect(response.status).toBe(403);
      },
    );

    it('el dueño de otra sede no puede crear en esta sede', async () => {
      const response = await auth(
        request(server()).post(discountCodesPath(e1.id)).send({
          code: 'AJENO',
          percentage: 10,
          validFrom: new Date(Date.now() - 60_000).toISOString(),
          validUntil: new Date(Date.now() + 86_400_000).toISOString(),
        }),
        'ownerE2',
      );
      expect(response.status).toBe(403);
    });

    it('el mismo código en minúsculas responde 409', async () => {
      const response = await auth(
        request(server()).post(discountCodesPath(e1.id)).send({
          code: 'verano10',
          percentage: 5,
          validFrom: new Date(Date.now() - 60_000).toISOString(),
          validUntil: new Date(Date.now() + 86_400_000).toISOString(),
        }),
        'ownerE1',
      );
      expectProblem(response, 409, 'DISCOUNT_CODE_EXISTS');
    });

    it.each([0, 101])('rechaza el porcentaje %p con 400', async (percentage) => {
      const response = await auth(
        request(server()).post(discountCodesPath(e1.id)).send({
          code: `RANGO${percentage}`,
          percentage,
          validFrom: new Date(Date.now() - 60_000).toISOString(),
          validUntil: new Date(Date.now() + 86_400_000).toISOString(),
        }),
        'ownerE1',
      );
      expectProblem(response, 400, 'VALIDATION_ERROR');
    });
  });

  describe('CU-17tj301jmkq — vista previa pública', () => {
    it('devuelve el porcentaje de un código vigente sin autenticación', async () => {
      await createCode(e1.id, { code: 'PUBLICO10', percentage: 10 });

      const response = await auth(
        request(server()).get(
          `/api/v1/public/establishments/${e1.slug}/discount-codes/publico10`,
        ),
        'anon',
      ).expect(200);

      expect(response.body).toEqual(expect.objectContaining({ code: 'PUBLICO10', percentage: 10 }));
    });

    it('oculta con el mismo 404 el código vencido y el de otra sede', async () => {
      await createCode(e1.id, {
        code: 'VENCIDOPRE',
        percentage: 10,
        validFrom: new Date(Date.now() - 10 * 86_400_000).toISOString(),
        validUntil: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      });
      await auth(
        request(server()).post(discountCodesPath(e2.id)).send({
          code: 'AJENOPRE',
          percentage: 15,
          validFrom: new Date(Date.now() - 60_000).toISOString(),
          validUntil: new Date(Date.now() + 86_400_000).toISOString(),
        }),
        'ownerE2',
      ).expect(201);

      const expired = await auth(
        request(server()).get(
          `/api/v1/public/establishments/${e1.slug}/discount-codes/VENCIDOPRE`,
        ),
        'anon',
      );
      expectProblem(expired, 404, 'DISCOUNT_CODE_NOT_FOUND');

      const foreign = await auth(
        request(server()).get(
          `/api/v1/public/establishments/${e1.slug}/discount-codes/AJENOPRE`,
        ),
        'anon',
      );
      expectProblem(foreign, 404, 'DISCOUNT_CODE_NOT_FOUND');
    });
  });

  describe('CU-17tj301jmkr / jmm8 — uso del código al reservar', () => {
    it('dos solicitudes simultáneas en franjas distintas: un solo descuento 100000→90000', async () => {
      const code = await createCode(e1.id, { code: 'CONCURRENTE10', percentage: 10 });
      const first = slot(10 * 60);
      const second = slot(11 * 60);

      const [a, b] = await Promise.all([
        bookingRequest({
          spaceId: spaceE1,
          paymentMethod: PaymentMethod.cash,
          startsAt: first.startsAt,
          endsAt: first.endsAt,
          discountCode: 'concurrente10',
        }),
        bookingRequest({
          spaceId: spaceE1,
          paymentMethod: PaymentMethod.cash,
          startsAt: second.startsAt,
          endsAt: second.endsAt,
          discountCode: 'CONCURRENTE10',
        }),
      ]);

      const responses = [a, b];
      const winners = responses.filter((response) => response.status === 201);
      const losers = responses.filter((response) => response.status === 422);

      // Exactamente una gana: el resto es el mismo error genérico, sin revelar
      // si el código existe en otra sede ni que ya fue usado.
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);
      expect(losers[0].body.code).toBe('DISCOUNT_CODE_NOT_APPLICABLE');

      const winner = winners[0].body as BookingBody;
      expect(winner).toEqual(
        expect.objectContaining({
          establishmentId: e1.id,
          playerId: users.playerA?.id,
          status: BookingStatus.confirmed,
          paymentMethod: PaymentMethod.cash,
          totalMinor: DISCOUNTED_TOTAL_MINOR,
          discountMinor: DISCOUNT_MINOR,
          discountPercent: 10,
          discountCode: 'CONCURRENTE10',
        }),
      );

      // La base confirma el cobro: una sola reserva descontada, la perdedora
      // no quedó escrita y el código apunta a la ganadora con un único uso.
      const persisted = await prisma.booking.findMany({
        where: { establishmentId: e1.id, discountCode: 'CONCURRENTE10' },
        select: { id: true, totalMinor: true, discountMinor: true, status: true },
      });
      expect(persisted).toHaveLength(1);
      expect(persisted[0]?.id).toBe(winner.id);
      expect(persisted[0]?.totalMinor).toBe(90_000n);
      expect(persisted[0]?.discountMinor).toBe(10_000n);
      expect(persisted[0]?.status).toBe(BookingStatus.confirmed);

      const loserSlot = winner.startsAt === first.startsAt ? second : first;
      const ghost = await prisma.booking.count({
        where: {
          spaceId: spaceE1,
          startsAt: new Date(loserSlot.startsAt),
          endsAt: new Date(loserSlot.endsAt),
        },
      });
      expect(ghost).toBe(0);

      const stored = await prisma.discountCode.findUniqueOrThrow({
        where: { id: code.id },
        select: { bookingId: true, usedAt: true, percentage: true },
      });
      expect(stored.bookingId).toBe(winner.id);
      expect(stored.usedAt).not.toBeNull();
      expect(stored.percentage).toBe(10);

      // El fallo revirtió la transacción completa: la franja perdedora sigue
      // libre y se puede reservar sin código.
      const availability = await auth(
        request(server()).get(
          `/api/v1/public/establishments/${e1.slug}/availability?date=${localDate(30)}`,
        ),
        'anon',
      ).expect(200);
      const freeSlot = (
        availability.body as {
          slots: Array<{ startsAt: string; available: boolean }>;
        }
      ).slots.find((entry) => entry.startsAt === loserSlot.startsAt);
      expect(freeSlot?.available).toBe(true);

      // El código ya usado se oculta en la vista previa.
      const preview = await auth(
        request(server()).get(
          `/api/v1/public/establishments/${e1.slug}/discount-codes/CONCURRENTE10`,
        ),
        'anon',
      );
      expectProblem(preview, 404, 'DISCOUNT_CODE_NOT_FOUND');

      // Reintentar con el código consumido responde el mismo 422; no aparece
      // una segunda reserva ni un segundo descuento.
      const retry = await bookingRequest({
        spaceId: spaceE1,
        paymentMethod: PaymentMethod.cash,
        startsAt: loserSlot.startsAt,
        endsAt: loserSlot.endsAt,
        discountCode: 'CONCURRENTE10',
      });
      expectProblem(retry, 422, 'DISCOUNT_CODE_NOT_APPLICABLE');
      expect(
        await prisma.booking.count({
          where: { establishmentId: e1.id, discountCode: 'CONCURRENTE10' },
        }),
      ).toBe(1);
    });

    it('el replay idempotente no consume el código dos veces', async () => {
      const code = await createCode(e1.id, { code: 'REPLAY5', percentage: 5 });
      const franja = slot(13 * 60);
      const body = {
        spaceId: spaceE1,
        paymentMethod: PaymentMethod.cash,
        startsAt: franja.startsAt,
        endsAt: franja.endsAt,
        discountCode: 'REPLAY5',
      };
      const key = randomUUID();

      const created = await bookingRequest(body, key).expect(201);
      const before = await prisma.discountCode.findUniqueOrThrow({
        where: { id: code.id },
        select: { usedAt: true, bookingId: true },
      });

      const replayed = await bookingRequest(body, key).expect(200);

      expect(replayed.body.id).toBe(created.body.id);
      expect(created.body.totalMinor).toBe('95000');
      expect(
        await prisma.booking.count({
          where: { establishmentId: e1.id, discountCode: 'REPLAY5' },
        }),
      ).toBe(1);

      const after = await prisma.discountCode.findUniqueOrThrow({
        where: { id: code.id },
        select: { usedAt: true, bookingId: true },
      });
      expect(after.bookingId).toBe(before.bookingId);
      expect(after.usedAt?.toISOString()).toBe(before.usedAt?.toISOString());
      expect(after.bookingId).toBe(created.body.id);
    });

    it('un código vencido responde 422 y no crea la reserva ni cobra', async () => {
      await createCode(e1.id, {
        code: 'VENCIDO10',
        percentage: 10,
        validFrom: new Date(Date.now() - 10 * 86_400_000).toISOString(),
        validUntil: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      });
      const franja = slot(15 * 60);

      const response = await bookingRequest({
        spaceId: spaceE1,
        paymentMethod: PaymentMethod.cash,
        startsAt: franja.startsAt,
        endsAt: franja.endsAt,
        discountCode: 'VENCIDO10',
      });
      expectProblem(response, 422, 'DISCOUNT_CODE_NOT_APPLICABLE');

      expect(
        await prisma.booking.count({
          where: { spaceId: spaceE1, startsAt: new Date(franja.startsAt) },
        }),
      ).toBe(0);
      const stored = await prisma.discountCode.findUniqueOrThrow({
        where: { establishmentId_code: { establishmentId: e1.id, code: 'VENCIDO10' } },
        select: { usedAt: true, bookingId: true },
      });
      expect(stored.usedAt).toBeNull();
      expect(stored.bookingId).toBeNull();
    });

    it('un código de otra sede responde 422 y no se reclama', async () => {
      const foreign = await auth(
        request(server()).post(discountCodesPath(e2.id)).send({
          code: 'AJENO20',
          percentage: 20,
          validFrom: new Date(Date.now() - 60_000).toISOString(),
          validUntil: new Date(Date.now() + 86_400_000).toISOString(),
        }),
        'ownerE2',
      ).expect(201);
      const franja = slot(16 * 60);

      const response = await bookingRequest({
        spaceId: spaceE1,
        paymentMethod: PaymentMethod.cash,
        startsAt: franja.startsAt,
        endsAt: franja.endsAt,
        discountCode: 'AJENO20',
      });
      expectProblem(response, 422, 'DISCOUNT_CODE_NOT_APPLICABLE');

      expect(
        await prisma.booking.count({
          where: { spaceId: spaceE1, startsAt: new Date(franja.startsAt) },
        }),
      ).toBe(0);
      const stored = await prisma.discountCode.findUniqueOrThrow({
        where: { id: (foreign.body as DiscountCodeBody).id },
        select: { usedAt: true, bookingId: true, establishmentId: true },
      });
      expect(stored.establishmentId).toBe(e2.id);
      expect(stored.usedAt).toBeNull();
      expect(stored.bookingId).toBeNull();
    });

    it('con pago con tarjeta el descuento se conserva en la espera de pago', async () => {
      const code = await createCode(e1.id, { code: 'TARJETA10', percentage: 10 });
      const franja = slot(17 * 60);

      const response = await bookingRequest({
        spaceId: spaceE1,
        paymentMethod: PaymentMethod.card,
        startsAt: franja.startsAt,
        endsAt: franja.endsAt,
        discountCode: 'TARJETA10',
      }).expect(201);

      const booking = response.body as BookingBody;
      expect(booking.status).toBe(BookingStatus.pending_payment);
      expect(booking.totalMinor).toBe(DISCOUNTED_TOTAL_MINOR);
      expect(booking.discountMinor).toBe(DISCOUNT_MINOR);
      expect(booking.discountCode).toBe('TARJETA10');
      expect(booking.expiresAt).not.toBeNull();

      const stored = await prisma.discountCode.findUniqueOrThrow({
        where: { id: code.id },
        select: { bookingId: true, usedAt: true },
      });
      expect(stored.bookingId).toBe(booking.id);
      expect(stored.usedAt).not.toBeNull();
    });
  });

  describe('CU-17tj301jmtp/u — promociones de la sede', () => {
    it('el dueño asocia un código y una cancha de su sede', async () => {
      const code = await createCode(e1.id, { code: 'PROMO10', percentage: 10 });

      const response = await auth(
        request(server()).post(promotionsPath(e1.id)).send({
          name: 'Noche de fútbol',
          description: '10 % en la cancha 1',
          discountCodeId: code.id,
          spaceId: spaceE1,
          startsAt: new Date(Date.now() + 86_400_000).toISOString(),
          endsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
        }),
        'ownerE1',
      ).expect(201);

      const promotion = response.body as PromotionBody;
      expect(promotion.discountCode).toEqual(
        expect.objectContaining({ id: code.id, code: 'PROMO10', percentage: 10 }),
      );
      expect(promotion.space).toEqual(expect.objectContaining({ id: spaceE1 }));
    });

    it('rechaza el código y la cancha de otra sede', async () => {
      const foreignCode = await prisma.discountCode.findUniqueOrThrow({
        where: { establishmentId_code: { establishmentId: e2.id, code: 'AJENO20' } },
        select: { id: true },
      });

      const badCode = await auth(
        request(server()).post(promotionsPath(e1.id)).send({
          name: 'Código ajeno',
          discountCodeId: foreignCode.id,
        }),
        'ownerE1',
      );
      expectProblem(badCode, 400, 'PROMOTION_DISCOUNT_CODE_INVALID');

      const badSpace = await auth(
        request(server()).post(promotionsPath(e1.id)).send({
          name: 'Cancha ajena',
          spaceId: spaceE2,
        }),
        'ownerE1',
      );
      expectProblem(badSpace, 400, 'PROMOTION_SPACE_INVALID');

      expect(await prisma.promotion.count({ where: { establishmentId: e1.id } })).toBe(1);
    });

    it('solo el dueño gestiona promociones y el nombre es único por sede', async () => {
      const staff = await auth(
        request(server()).post(promotionsPath(e1.id)).send({ name: 'Staff no puede' }),
        'staffE1',
      );
      expect(staff.status).toBe(403);

      const duplicate = await auth(
        request(server()).post(promotionsPath(e1.id)).send({ name: 'Noche de fútbol' }),
        'ownerE1',
      );
      expectProblem(duplicate, 409, 'PROMOTION_NAME_EXISTS');
    });

    it('editar con null desasocia el código y con un id lo vuelve a asociar', async () => {
      const promotion = await prisma.promotion.findFirstOrThrow({
        where: { establishmentId: e1.id, name: 'Noche de fútbol' },
        select: { id: true, discountCodeId: true },
      });

      const detached = await auth(
        request(server())
          .patch(`${promotionsPath(e1.id)}/${promotion.id}`)
          .send({ discountCodeId: null }),
        'ownerE1',
      ).expect(200);
      expect((detached.body as PromotionBody).discountCode).toBeNull();

      const attached = await auth(
        request(server())
          .patch(`${promotionsPath(e1.id)}/${promotion.id}`)
          .send({ discountCodeId: promotion.discountCodeId }),
        'ownerE1',
      ).expect(200);
      expect((attached.body as PromotionBody).discountCode).toEqual(
        expect.objectContaining({ code: 'PROMO10' }),
      );

      const list = await auth(
        request(server()).get(promotionsPath(e1.id)),
        'staffE1',
      ).expect(200);
      expect(list.body).toHaveLength(1);
    });
  });
});
