import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  BookingStatus,
  EstablishmentStatus,
  GroupScope,
  MembershipStatus,
  PaymentMethod,
} from '@prisma/client';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { sign } from 'jsonwebtoken';
import {
  AUTHORIZATION_SERVICE,
  PLAN_KIND,
  type AuthorizationService,
  type QueryPlan,
} from '@/common/authz/authorization.types';
import { provisionEstablishmentGroups } from '@/common/authz/establishment-groups';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { AppConfigService } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';
import { dayOfWeekForDateOnly } from '@/common/time/zoned-time';

jest.setTimeout(180_000);

const ORIGIN = 'http://localhost:5173';
const TIMEZONE = 'America/Bogota';

/**
 * PDP double: `own` se concede cuando el permiso existe (el servicio valida la
 * propiedad del recurso) y `establishment` exige la misma sede en el recurso.
 */
function scopedPdp(): AuthorizationService {
  return {
    async can(principal, resourceKind, action, resource): Promise<boolean> {
      const scope = principal.permissions[`${resourceKind}:${action}`];
      if (!scope) return false;
      if (scope === 'platform') return true;
      if (scope === 'own') return true;
      if (scope === 'establishment') {
        return (
          typeof principal.establishmentId === 'string' &&
          resource?.establishmentId === principal.establishmentId
        );
      }
      return false;
    },
    async plan(principal, resourceKind, action): Promise<QueryPlan> {
      const scope = principal.permissions[`${resourceKind}:${action}`];
      if (!scope) return { kind: PLAN_KIND.ALWAYS_DENIED };
      if (scope === 'platform' || scope === 'own') {
        return { kind: PLAN_KIND.ALWAYS_ALLOWED };
      }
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
    },
  };
}

interface FixtureUser {
  id: string;
  token: string;
}

let app: INestApplication;
let prisma: PrismaService;

const users: Record<string, FixtureUser> = {};
const establishments: Record<string, string> = {};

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

function auth(builder: request.Test, label: string): request.Test {
  return builder
    .set('Authorization', `Bearer ${users[label].token}`)
    .set('Origin', ORIGIN);
}

describe('Noticias y convocatorias (e2e)', () => {
  let bookingA: string;
  let bookingB: string;
  let bookingPending: string;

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

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;

    // Las tablas son nuevas y de esta suite: se vacían para que el muro general
    // no traiga noticias de otra corrida.
    await prisma.call.deleteMany();
    await prisma.news.deleteMany();

    const playerGroup = await prisma.securityGroup.findFirstOrThrow({
      where: { establishmentId: null, slug: 'player' },
      select: { id: true },
    });
    const adminGroup = await prisma.securityGroup.findFirstOrThrow({
      where: { establishmentId: null, slug: 'platform-admin' },
      select: { id: true },
    });

    async function createUser(label: string, admin = false): Promise<FixtureUser> {
      const user = await prisma.user.create({
        data: { email: `nc-${label}-${suffix}@example.test` },
        select: { id: true },
      });
      await prisma.userGlobalGroup.createMany({
        data: [
          { userId: user.id, groupId: playerGroup.id, groupScope: GroupScope.global },
          ...(admin
            ? [{ userId: user.id, groupId: adminGroup.id, groupScope: GroupScope.global }]
            : []),
        ],
      });
      return { id: user.id, token: tokenFor(user.id) };
    }

    users.admin = await createUser('admin', true);
    users.ownerA = await createUser('owner-a');
    users.ownerB = await createUser('owner-b');
    users.staffA = await createUser('staff-a');
    users.playerA = await createUser('player-a');
    users.playerB = await createUser('player-b');
    users.playerC = await createUser('player-c');

    for (const [key, planId] of [
      ['A', 'basic'],
      ['B', 'free'],
    ] as const) {
      const establishment = await prisma.establishment.create({
        data: {
          name: `NC ${key}`,
          slug: `nc-${key}-${suffix}`,
          timezone: TIMEZONE,
          currency: 'COP',
          status: EstablishmentStatus.active,
          planId,
        },
        select: { id: true },
      });
      establishments[key] = establishment.id;
      await prisma.$transaction(async (tx) => {
        await provisionEstablishmentGroups(tx, establishment.id);
      });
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

    await addMembership(users.ownerA.id, establishments.A, 'owner');
    await addMembership(users.staffA.id, establishments.A, 'staff');
    await addMembership(users.ownerB.id, establishments.B, 'owner');

    const date = new Date();
    date.setUTCDate(date.getUTCDate() + 30);
    const dateOnly = date.toISOString().slice(0, 10);

    const space = await prisma.space.create({
      data: {
        establishmentId: establishments.A,
        name: 'NC Cancha',
        slug: `nc-cancha-${suffix}`,
        sport: 'futbol',
        slotMinutes: 60,
        bufferMinutes: 0,
        operatingHours: {
          create: [
            {
              dayOfWeek: dayOfWeekForDateOnly(dateOnly),
              opensAtMinutes: 9 * 60,
              closesAtMinutes: 18 * 60,
            },
          ],
        },
      },
      select: { id: true },
    });

    async function createBooking(
      hour: number,
      status: BookingStatus = BookingStatus.confirmed,
    ): Promise<string> {
      const startsAt = new Date(`${dateOnly}T${String(hour).padStart(2, '0')}:00:00.000Z`);
      const endsAt = new Date(startsAt.getTime() + 60 * 60 * 1000);
      const booking = await prisma.booking.create({
        data: {
          publicCode: `NC${hour}${suffix}`.slice(0, 20),
          establishmentId: establishments.A,
          spaceId: space.id,
          playerId: users.playerA.id,
          createdByUserId: users.playerA.id,
          startsAt,
          endsAt,
          status,
          paymentMethod: PaymentMethod.cash,
          totalMinor: 0n,
          currency: 'COP',
          expiresAt:
            status === BookingStatus.pending_payment
              ? new Date(Date.now() + 15 * 60 * 1000)
              : null,
        },
        select: { id: true },
      });
      return booking.id;
    }

    bookingA = await createBooking(9);
    bookingB = await createBooking(10);
    bookingPending = await createBooking(11, BookingStatus.pending_payment);
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.news.deleteMany({
        where: { establishmentId: { in: Object.values(establishments) } },
      });
      await prisma.news.deleteMany({
        where: { establishmentId: null, title: { startsWith: 'E2E General' } },
      });
      await prisma.establishment.deleteMany({
        where: { id: { in: Object.values(establishments) } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: Object.values(users).map((user) => user.id) } },
      });
    }
    if (app) await app.close();
  });

  describe('noticias', () => {
    it('el dueño publica una noticia de su sede con el plan básico', async () => {
      const response = await auth(
        request(server())
          .post(`/api/v1/establishments/${establishments.A}/news`)
          .send({ title: 'Nueva cancha', body: 'Abrimos la cancha 4 este sábado.' }),
        'ownerA',
      ).expect(201);

      expect(response.body).toEqual({
        id: expect.any(String),
        establishmentId: establishments.A,
        authorId: users.ownerA.id,
        title: 'Nueva cancha',
        body: 'Abrimos la cancha 4 este sábado.',
        publishedAt: expect.any(String),
      });
    });

    it('la sede gratuita no publica: 403 por capacidad y sin fila escrita', async () => {
      const response = await auth(
        request(server())
          .post(`/api/v1/establishments/${establishments.B}/news`)
          .send({ title: 'Sin plan', body: 'No debería publicarse.' }),
        'ownerB',
      ).expect(403);

      expect(response.body.code).toBe('CAPABILITY_DENIED');
      expect(
        await prisma.news.count({
          where: { establishmentId: establishments.B },
        }),
      ).toBe(0);
    });

    it('el dueño de otra sede no publica en una sede ajena', async () => {
      await auth(
        request(server())
          .post(`/api/v1/establishments/${establishments.A}/news`)
          .send({ title: 'Ajena', body: 'No debería publicarse.' }),
        'ownerB',
      ).expect(403);
    });

    it('el staff lee las noticias de su sede pero no publica', async () => {
      const list = await auth(
        request(server()).get(`/api/v1/establishments/${establishments.A}/news`),
        'staffA',
      ).expect(200);

      expect(list.body.items).toHaveLength(1);
      expect(list.body.items[0].title).toBe('Nueva cancha');

      await auth(
        request(server())
          .post(`/api/v1/establishments/${establishments.A}/news`)
          .send({ title: 'Staff', body: 'El staff no publica.' }),
        'staffA',
      ).expect(403);
    });

    it('el Maestro publica la noticia general y el jugador la ve en /news', async () => {
      const created = await auth(
        request(server())
          .post('/api/v1/news')
          .send({ title: 'E2E General', body: 'Noticia de toda la plataforma.' }),
        'admin',
      ).expect(201);

      expect(created.body.establishmentId).toBeNull();

      const list = await auth(
        request(server()).get('/api/v1/news'),
        'playerA',
      ).expect(200);

      expect(list.body.items).toHaveLength(1);
      expect(list.body.items[0].title).toBe('E2E General');

      // La noticia de la sede no aparece en el muro general.
      expect(
        list.body.items.some((item: { establishmentId: string | null }) =>
          item.establishmentId,
        ),
      ).toBe(false);
    });

    it('un dueño no publica la noticia general aunque tenga noticias.crear', async () => {
      await auth(
        request(server())
          .post('/api/v1/news')
          .send({ title: 'E2E General', body: 'Intento de dueño.' }),
        'ownerA',
      ).expect(403);
    });

    it('el listado de sede no mezcla la noticia general', async () => {
      const list = await auth(
        request(server()).get(`/api/v1/establishments/${establishments.A}/news`),
        'ownerA',
      ).expect(200);

      expect(list.body.items).toHaveLength(1);
      expect(list.body.items[0].establishmentId).toBe(establishments.A);
    });
  });

  describe('convocatorias', () => {
    let callId: string;

    it('el plan básico no incluye convocatorias.lanzar: 403 antes del controlador', async () => {
      const response = await auth(
        request(server())
          .post(`/api/v1/me/bookings/${bookingA}/call`)
          .send({ description: 'Faltan dos para jugar el sábado.', slots: 2 }),
        'playerA',
      ).expect(403);

      expect(response.body.code).toBe('CAPABILITY_DENIED');
      expect(await prisma.call.count()).toBe(0);
    });

    it('con premium, el jugador lanza la convocatoria sobre su reserva', async () => {
      await prisma.establishment.update({
        where: { id: establishments.A },
        data: { planId: 'premium' },
      });

      const response = await auth(
        request(server())
          .post(`/api/v1/me/bookings/${bookingA}/call`)
          .send({ description: 'Faltan dos para jugar el sábado.', slots: 2 }),
        'playerA',
      ).expect(201);

      callId = response.body.id as string;
      expect(response.body).toMatchObject({
        establishmentId: establishments.A,
        bookingId: bookingA,
        createdByUserId: users.playerA.id,
        description: 'Faltan dos para jugar el sábado.',
        slots: 2,
        status: 'open',
        joinedCount: 0,
        remainingSlots: 2,
        participants: [],
      });
    });

    it('exige descripción y cupos válidos', async () => {
      await auth(
        request(server())
          .post(`/api/v1/me/bookings/${bookingB}/call`)
          .send({ description: 'Corta', slots: 2 }),
        'playerA',
      ).expect(400);

      await auth(
        request(server())
          .post(`/api/v1/me/bookings/${bookingB}/call`)
          .send({ description: 'Descripción suficientemente larga.' }),
        'playerA',
      ).expect(400);

      await auth(
        request(server())
          .post(`/api/v1/me/bookings/${bookingB}/call`)
          .send({ description: 'Descripción suficientemente larga.', slots: 0 }),
        'playerA',
      ).expect(400);
    });

    it('solo se lanza sobre una reserva propia y confirmada', async () => {
      await auth(
        request(server())
          .post(`/api/v1/me/bookings/${bookingB}/call`)
          .send({ description: 'Reserva de otro jugador.', slots: 1 }),
        'playerB',
      ).expect(404);

      await auth(
        request(server())
          .post(`/api/v1/me/bookings/${bookingPending}/call`)
          .send({ description: 'Reserva sin confirmar.', slots: 1 }),
        'playerA',
      ).expect(409);
    });

    it('una reserva admite una sola convocatoria', async () => {
      const response = await auth(
        request(server())
          .post(`/api/v1/me/bookings/${bookingA}/call`)
          .send({ description: 'Segunda convocatoria.', slots: 1 }),
        'playerA',
      ).expect(409);

      expect(response.body.code).toBe('CALL_ALREADY_EXISTS');
      expect(await prisma.call.count()).toBe(1);
    });

    it('otro jugador la ve y se adhiere una sola vez', async () => {
      const visible = await auth(
        request(server()).get(`/api/v1/calls/${callId}`),
        'playerB',
      ).expect(200);

      expect(visible.body.id).toBe(callId);

      const joined = await auth(
        request(server()).post(`/api/v1/calls/${callId}/join`),
        'playerB',
      ).expect(200);

      expect(joined.body.joinedCount).toBe(1);
      expect(joined.body.remainingSlots).toBe(1);
      expect(joined.body.participants).toEqual([
        { userId: users.playerB.id, joinedAt: expect.any(String) },
      ]);

      const repeated = await auth(
        request(server()).post(`/api/v1/calls/${callId}/join`),
        'playerB',
      ).expect(409);

      expect(repeated.body.code).toBe('CALL_ALREADY_JOINED');
      expect(await prisma.callParticipant.count({ where: { callId } })).toBe(1);
    });

    it('el organizador no ocupa cupo', async () => {
      const response = await auth(
        request(server()).post(`/api/v1/calls/${callId}/join`),
        'playerA',
      ).expect(409);

      expect(response.body.code).toBe('CALL_ORGANIZER_CANNOT_JOIN');
    });

    it('dos adhesiones simultáneas por el último cupo: solo una entra', async () => {
      const created = await auth(
        request(server())
          .post(`/api/v1/me/bookings/${bookingB}/call`)
          .send({ description: 'Último cupo disponible.', slots: 1 }),
        'playerA',
      ).expect(201);

      const [first, second] = await Promise.all([
        auth(
          request(server()).post(`/api/v1/calls/${created.body.id}/join`),
          'playerB',
        ),
        auth(
          request(server()).post(`/api/v1/calls/${created.body.id}/join`),
          'playerC',
        ),
      ]);

      const statuses = [first.status, second.status].sort();
      expect(statuses).toEqual([200, 409]);

      const detail = await auth(
        request(server()).get(`/api/v1/calls/${created.body.id}`),
        'playerC',
      ).expect(200);

      expect(detail.body.joinedCount).toBe(1);
      expect(detail.body.remainingSlots).toBe(0);
      expect(
        await prisma.callParticipant.count({
          where: { callId: created.body.id },
        }),
      ).toBe(1);
    });
  });
});
