import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  BookingStatus,
  EstablishmentStatus,
  GroupScope,
  MembershipStatus,
  NewsStatus,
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
  let bookingOtherPlayer: string;
  let bookingToCancel: string;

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
      playerId: string = users.playerA.id,
      createdByUserId: string = users.playerA.id,
    ): Promise<string> {
      const startsAt = new Date(`${dateOnly}T${String(hour).padStart(2, '0')}:00:00.000Z`);
      const endsAt = new Date(startsAt.getTime() + 60 * 60 * 1000);
      const booking = await prisma.booking.create({
        data: {
          publicCode: `NC${hour}${suffix}`.slice(0, 20),
          establishmentId: establishments.A,
          spaceId: space.id,
          playerId,
          createdByUserId,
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
    // Creada por otro jugador pero jugada por playerB: convoca el jugador.
    bookingOtherPlayer = await createBooking(
      12,
      BookingStatus.confirmed,
      users.playerB.id,
      users.playerA.id,
    );
    bookingToCancel = await createBooking(13);
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.news.deleteMany({
        where: { establishmentId: { in: Object.values(establishments) } },
      });
      await prisma.news.deleteMany({
        where: { establishmentId: null, title: { startsWith: 'E2E' } },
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
        endsAt: null,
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

  describe('feed público de noticias', () => {
    const seeded: Record<string, string> = {};

    beforeAll(async () => {
      const suffix = `pub-${Date.now()}`;
      const suspended = await prisma.establishment.create({
        data: {
          name: 'NC C',
          slug: `nc-c-${suffix}`,
          timezone: TIMEZONE,
          currency: 'COP',
          status: EstablishmentStatus.suspended,
          planId: 'basic',
        },
        select: { id: true },
      });
      establishments.C = suspended.id;

      const past = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
      const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const inTwoDays = new Date(Date.now() + 48 * 60 * 60 * 1000);

      async function seed(
        key: string,
        data: {
          establishmentId: string | null;
          title: string;
          status?: NewsStatus;
          publishedAt?: Date;
          endsAt?: Date;
        },
      ): Promise<void> {
        const created = await prisma.news.create({
          data: {
            establishmentId: data.establishmentId,
            authorId: users.ownerA.id,
            title: data.title,
            body: 'Contenido de prueba del feed público.',
            status: data.status ?? NewsStatus.active,
            ...(data.publishedAt ? { publishedAt: data.publishedAt } : {}),
            ...(data.endsAt ? { endsAt: data.endsAt } : {}),
          },
          select: { id: true },
        });
        seeded[key] = created.id;
      }

      await seed('venue', {
        establishmentId: establishments.A,
        title: 'E2E Público activa',
      });
      await seed('general', {
        establishmentId: null,
        title: 'E2E Público general',
      });
      await seed('expiring', {
        establishmentId: establishments.A,
        title: 'E2E Público vigente con fin',
        endsAt: tomorrow,
      });
      await seed('inactive', {
        establishmentId: establishments.A,
        title: 'E2E Público inactiva',
        status: NewsStatus.inactive,
      });
      await seed('expired', {
        establishmentId: establishments.A,
        title: 'E2E Público caducada',
        publishedAt: past,
        endsAt: yesterday,
      });
      await seed('scheduled', {
        establishmentId: establishments.A,
        title: 'E2E Público programada',
        publishedAt: inTwoDays,
      });
      await seed('suspended', {
        establishmentId: establishments.C,
        title: 'E2E Público sede suspendida',
      });
    });

    it('sin token, sirve solo noticias activas, vigentes y de sede activa', async () => {
      const response = await request(server())
        .get('/api/v1/public/news?limit=50')
        .expect(200);

      const items = response.body.items as Array<Record<string, unknown>>;
      const ids = items.map((item) => item.id as string);

      expect(ids).toEqual(expect.arrayContaining([seeded.venue, seeded.general, seeded.expiring]));
      expect(ids).not.toContain(seeded.inactive);
      expect(ids).not.toContain(seeded.expired);
      expect(ids).not.toContain(seeded.scheduled);
      expect(ids).not.toContain(seeded.suspended);

      // Ruta anónima: nunca viaja quién publicó.
      for (const item of items) {
        expect(item).not.toHaveProperty('authorId');
      }

      const venue = items.find((item) => item.id === seeded.venue);
      expect(venue).toEqual({
        id: seeded.venue,
        establishmentId: establishments.A,
        title: 'E2E Público activa',
        body: 'Contenido de prueba del feed público.',
        publishedAt: expect.any(String),
        endsAt: null,
      });

      const expiring = items.find((item) => item.id === seeded.expiring);
      expect(expiring?.endsAt).toEqual(expect.any(String));
    });

    it('pagina el feed con cursor', async () => {
      const first = await request(server())
        .get('/api/v1/public/news?limit=1')
        .expect(200);

      expect(first.body.items).toHaveLength(1);
      expect(first.body.hasMore).toBe(true);
      expect(first.body.nextCursor).toEqual(expect.any(String));

      const second = await request(server())
        .get(`/api/v1/public/news?limit=1&cursor=${first.body.nextCursor}`)
        .expect(200);

      expect(second.body.items[0].id).not.toBe(first.body.items[0].id);
    });

    it('el detalle devuelve la noticia pública sin authorId', async () => {
      const response = await request(server())
        .get(`/api/v1/public/news/${seeded.general}`)
        .expect(200);

      expect(response.body).toEqual({
        id: seeded.general,
        establishmentId: null,
        title: 'E2E Público general',
        body: 'Contenido de prueba del feed público.',
        publishedAt: expect.any(String),
        endsAt: null,
      });
    });

    it('el detalle responde 404 para lo no visible y 400 para un id inválido', async () => {
      for (const key of ['inactive', 'expired', 'scheduled', 'suspended']) {
        const response = await request(server())
          .get(`/api/v1/public/news/${seeded[key]}`)
          .expect(404);

        expect(response.body.code).toBe('NEWS_NOT_FOUND');
      }

      await request(server())
        .get('/api/v1/public/news/no-es-un-uuid')
        .expect(400);
    });

    it('la noticia general inactiva tampoco sale por el feed', async () => {
      await prisma.news.update({
        where: { id: seeded.general },
        data: { status: NewsStatus.inactive },
      });

      const response = await request(server())
        .get('/api/v1/public/news?limit=50')
        .expect(200);

      const ids = (response.body.items as Array<{ id: string }>).map(
        (item) => item.id,
      );
      expect(ids).not.toContain(seeded.general);
    });
  });

  describe('convocatorias', () => {
    let callId: string;
    let fullCallId: string;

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

    it('la capacidad se resuelve por la sede de la reserva aunque la query pida otra', async () => {
      // B tiene premium; A sigue en básico. Si el guard atendiera la query, la
      // petición pasaría y crearía la convocatoria en A con el plan de B.
      await prisma.establishment.update({
        where: { id: establishments.B },
        data: { planId: 'premium' },
      });

      const response = await auth(
        request(server())
          .post(
            `/api/v1/me/bookings/${bookingA}/call?establishmentId=${establishments.B}`,
          )
          .send({ description: 'Intento con el plan de otra sede.', slots: 2 }),
        'playerA',
      ).expect(403);

      expect(response.body.code).toBe('CAPABILITY_DENIED');
      expect(await prisma.call.count()).toBe(0);

      await prisma.establishment.update({
        where: { id: establishments.B },
        data: { planId: 'free' },
      });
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

    it('exige el jugador real: quien creó la reserva no convoca si no juega', async () => {
      // bookingOtherPlayer la creó playerA pero la juega playerB.
      await auth(
        request(server())
          .post(`/api/v1/me/bookings/${bookingOtherPlayer}/call`)
          .send({ description: 'Convocatoria del creador, no del jugador.', slots: 2 }),
        'playerA',
      ).expect(404);

      expect(await prisma.call.count()).toBe(1);

      const created = await auth(
        request(server())
          .post(`/api/v1/me/bookings/${bookingOtherPlayer}/call`)
          .send({ description: 'Convocatoria del jugador de la reserva.', slots: 2 }),
        'playerB',
      ).expect(201);

      expect(created.body).toMatchObject({
        establishmentId: establishments.A,
        bookingId: bookingOtherPlayer,
        createdByUserId: users.playerB.id,
      });
    });

    it('no admite adhesiones a una reserva cancelada y la saca del listado', async () => {
      const created = await auth(
        request(server())
          .post(`/api/v1/me/bookings/${bookingToCancel}/call`)
          .send({ description: 'Convocatoria que pierde su reserva.', slots: 2 }),
        'playerA',
      ).expect(201);

      await prisma.booking.update({
        where: { id: bookingToCancel },
        data: { status: BookingStatus.cancelled },
      });

      const denied = await auth(
        request(server()).post(`/api/v1/calls/${created.body.id}/join`),
        'playerC',
      ).expect(409);

      expect(denied.body.code).toBe('CALL_BOOKING_CANCELLED');
      expect(
        await prisma.callParticipant.count({
          where: { callId: created.body.id },
        }),
      ).toBe(0);

      const list = await auth(
        request(server()).get('/api/v1/calls?limit=50'),
        'playerC',
      ).expect(200);

      const ids = (list.body.items as Array<{ id: string }>).map(
        (row) => row.id,
      );
      expect(ids).not.toContain(created.body.id);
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

      fullCallId = created.body.id as string;
    });

    it('el listado exige token', async () => {
      await request(server()).get('/api/v1/calls').expect(401);
    });

    it('lista las convocatorias abiertas sin datos personales', async () => {
      const response = await auth(
        request(server()).get('/api/v1/calls?limit=50'),
        'playerB',
      ).expect(200);

      const item = (
        response.body.items as Array<Record<string, unknown>>
      ).find((row) => row.id === callId);

      expect(item).toEqual({
        id: callId,
        establishmentId: establishments.A,
        description: 'Faltan dos para jugar el sábado.',
        slots: 2,
        status: 'open',
        joinedCount: 1,
        remainingSlots: 1,
        createdAt: expect.any(String),
        joinedByMe: true,
        organizedByMe: false,
      });

      // Sin identidades ni referencias personales en el listado.
      for (const row of response.body.items as Array<Record<string, unknown>>) {
        expect(row).not.toHaveProperty('createdByUserId');
        expect(row).not.toHaveProperty('bookingId');
        expect(row).not.toHaveProperty('participants');
      }

      // Para el organizador la misma fila se ve como propia y sin adhesión.
      const asOrganizer = await auth(
        request(server()).get('/api/v1/calls?limit=50'),
        'playerA',
      ).expect(200);

      const own = (
        asOrganizer.body.items as Array<Record<string, unknown>>
      ).find((row) => row.id === fullCallId);
      expect(own).toMatchObject({ organizedByMe: true, joinedByMe: false });
    });

    it('acota el listado por sede', async () => {
      const mine = await auth(
        request(server()).get(
          `/api/v1/calls?establishmentId=${establishments.A}`,
        ),
        'playerC',
      ).expect(200);

      expect((mine.body.items as Array<{ id: string }>).length).toBeGreaterThan(0);

      const other = await auth(
        request(server()).get(
          `/api/v1/calls?establishmentId=${establishments.B}`,
        ),
        'playerC',
      ).expect(200);

      expect(other.body.items).toEqual([]);
    });

    it('una convocatoria cerrada deja de listarse', async () => {
      await prisma.call.update({
        where: { id: fullCallId },
        data: { status: 'closed' },
      });

      const response = await auth(
        request(server()).get('/api/v1/calls?limit=50'),
        'playerC',
      ).expect(200);

      const ids = (response.body.items as Array<{ id: string }>).map(
        (row) => row.id,
      );
      expect(ids).not.toContain(fullCallId);
      expect(ids).toContain(callId);
    });

    it('pagina el listado con cursor y rechaza uno inválido', async () => {
      await prisma.call.update({
        where: { id: fullCallId },
        data: { status: 'open' },
      });

      const first = await auth(
        request(server()).get('/api/v1/calls?limit=1'),
        'playerC',
      ).expect(200);

      expect(first.body.items).toHaveLength(1);
      expect(first.body.hasMore).toBe(true);
      expect(first.body.nextCursor).toEqual(expect.any(String));

      const second = await auth(
        request(server()).get(
          `/api/v1/calls?limit=1&cursor=${first.body.nextCursor}`,
        ),
        'playerC',
      ).expect(200);

      expect(second.body.items[0].id).not.toBe(first.body.items[0].id);

      await auth(
        request(server()).get('/api/v1/calls?cursor=no-es-un-cursor'),
        'playerC',
      ).expect(400);
    });
  });
});
