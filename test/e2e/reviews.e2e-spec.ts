import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  BookingStatus,
  EstablishmentStatus,
  PaymentMethod,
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
import { PrismaService } from '@/prisma/prisma.service';

jest.setTimeout(90_000);

/**
 * Calificaciones y reseñas de sede (HTTP e2e).
 *
 * Las fixtures se crean con Prisma para no depender del flujo de reservas: lo
 * que se prueba es la elegibilidad (reserva completada), la unicidad de la
 * reseña por persona y sede, el promedio publicado y que el catálogo recomiende
 * primero las sedes mejor calificadas.
 */

const ORIGIN = 'http://localhost:5173';
const CITY = 'Reviewsville';

/** PDP doble: estas rutas son de autoservicio y no consultan permisos. */
function scopedPdp(): AuthorizationService {
  return {
    async can(): Promise<boolean> {
      return true;
    },
    async plan(): Promise<QueryPlan> {
      return { kind: PLAN_KIND.ALWAYS_ALLOWED };
    },
  };
}

interface FixtureUser {
  id: string;
  email: string;
  token: string;
}

let app: INestApplication;
let prisma: PrismaService;
let reviewed: { id: string; slug: string };
let unreviewed: { id: string; slug: string };
let inactive: { id: string; slug: string };
let playerA: FixtureUser;
let playerB: FixtureUser;
let playerC: FixtureUser;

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

function withUser(builder: request.Test, user: FixtureUser): request.Test {
  return builder
    .set('Authorization', `Bearer ${user.token}`)
    .set('Origin', ORIGIN);
}

function saveReview(
  user: FixtureUser,
  establishmentId: string,
  body: Record<string, unknown>,
) {
  return withUser(
    request(server()).put(`/api/v1/me/establishments/${establishmentId}/review`),
    user,
  ).send(body);
}

function publicReviews(slug: string, query = '') {
  return request(server()).get(
    `/api/v1/public/establishments/${slug}/reviews${query}`,
  );
}

describe('Calificaciones y reseñas de sede (HTTP e2e)', () => {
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

    const createEstablishment = (label: string, status: EstablishmentStatus) =>
      prisma.establishment.create({
        data: {
          name: `Reviews ${label}`,
          slug: `reviews-${label}-${suffix}`,
          timezone: 'America/Bogota',
          currency: 'COP',
          city: CITY,
          address: 'Calle 100 #10-20',
          status,
        },
        select: { id: true, slug: true },
      });

    reviewed = await createEstablishment('uno', EstablishmentStatus.active);
    unreviewed = await createEstablishment('dos', EstablishmentStatus.active);
    inactive = await createEstablishment('tres', EstablishmentStatus.suspended);

    const space = await prisma.space.create({
      data: {
        establishmentId: reviewed.id,
        name: 'Cancha Reviews',
        slug: `cancha-reviews-${suffix}`,
        sport: 'futbol',
        slotMinutes: 60,
        bufferMinutes: 0,
      },
      select: { id: true },
    });

    const createPlayer = async (
      label: string,
      firstName: string,
      lastName: string,
    ): Promise<FixtureUser> => {
      const email = `reviews-${label}-${suffix}@example.test`;
      const user = await prisma.user.create({
        data: {
          email,
          profile: { create: { firstName, lastName } },
        },
        select: { id: true },
      });
      return { id: user.id, email, token: tokenFor(user.id) };
    };

    playerA = await createPlayer('ana', 'Ana', 'Restrepo');
    playerB = await createPlayer('carlos', 'Carlos', 'Gómez');
    playerC = await createPlayer('sin-reserva', 'Diana', 'Pérez');

    const createBooking = (playerId: string, status: BookingStatus) =>
      prisma.booking.create({
        data: {
          publicCode: `RV${randomUUID().replace(/-/g, '').slice(0, 18).toUpperCase()}`,
          establishmentId: reviewed.id,
          spaceId: space.id,
          playerId,
          createdByUserId: playerId,
          startsAt: new Date('2026-12-01T15:00:00.000Z'),
          endsAt: new Date('2026-12-01T16:00:00.000Z'),
          status,
          paymentMethod: PaymentMethod.card,
          totalMinor: 30_000n,
          currency: 'COP',
        },
        select: { id: true },
      });

    await createBooking(playerA.id, BookingStatus.completed);
    await createBooking(playerB.id, BookingStatus.completed);
    // Una reserva cancelada no habilita la reseña.
    await createBooking(playerC.id, BookingStatus.cancelled);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('sin reseñas la lista pública responde vacía y la ficha no tiene promedio', async () => {
    const list = await publicReviews(reviewed.slug).expect(200);
    expect(list.body).toEqual({
      items: [],
      nextCursor: null,
      hasMore: false,
      ratingAverage: null,
      ratingCount: 0,
    });

    const detail = await request(server())
      .get(`/api/v1/public/establishments/${reviewed.slug}`)
      .set('Origin', ORIGIN)
      .expect(200);
    expect(detail.body.ratingAverage).toBeNull();
    expect(detail.body.ratingCount).toBe(0);
  });

  it('quien no tiene reserva completada no puede calificar', async () => {
    const refused = await saveReview(playerC, reviewed.id, { rating: 5 }).expect(
      403,
    );
    expect(refused.body.code).toBe('REVIEW_NOT_ELIGIBLE');

    const own = await withUser(
      request(server()).get(`/api/v1/me/establishments/${reviewed.id}/review`),
      playerC,
    ).expect(200);
    expect(own.body).toMatchObject({ review: null, canReview: false });

    const list = await publicReviews(reviewed.slug).expect(200);
    expect(list.body.ratingCount).toBe(0);
  });

  it('calificar con reserva completada publica la reseña y el promedio', async () => {
    const saved = await saveReview(playerA, reviewed.id, {
      rating: 5,
      comment: '  Canchas impecables  ',
    }).expect(200);

    expect(saved.body).toMatchObject({
      review: {
        rating: 5,
        comment: 'Canchas impecables',
        authorName: 'Ana R.',
      },
      canReview: true,
      ratingAverage: 5,
      ratingCount: 1,
    });
    expect(JSON.stringify(saved.body)).not.toContain(playerA.id);
    expect(JSON.stringify(saved.body)).not.toContain(playerA.email);

    const list = await publicReviews(reviewed.slug).expect(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({
      rating: 5,
      comment: 'Canchas impecables',
      authorName: 'Ana R.',
    });
    expect(list.body).toMatchObject({ ratingAverage: 5, ratingCount: 1 });
    expect(JSON.stringify(list.body)).not.toContain(playerA.email);

    const detail = await request(server())
      .get(`/api/v1/public/establishments/${reviewed.slug}`)
      .set('Origin', ORIGIN)
      .expect(200);
    expect(detail.body).toMatchObject({ ratingAverage: 5, ratingCount: 1 });
  });

  it('volver a calificar actualiza la misma reseña y recalcula el promedio', async () => {
    const updated = await saveReview(playerA, reviewed.id, { rating: 3 }).expect(
      200,
    );

    expect(updated.body).toMatchObject({
      review: { rating: 3, comment: null, authorName: 'Ana R.' },
      ratingAverage: 3,
      ratingCount: 1,
    });

    const list = await publicReviews(reviewed.slug).expect(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body).toMatchObject({ ratingAverage: 3, ratingCount: 1 });
  });

  it('otra reserva completada suma su estrella y el catálogo recomienda por promedio', async () => {
    const saved = await saveReview(playerB, reviewed.id, {
      rating: 5,
      comment: 'Muy bien',
    }).expect(200);
    expect(saved.body).toMatchObject({
      review: { rating: 5, authorName: 'Carlos G.' },
      ratingAverage: 4,
      ratingCount: 2,
    });

    const list = await publicReviews(reviewed.slug).expect(200);
    expect(
      list.body.items.map((item: { authorName: string }) => item.authorName),
    ).toEqual(['Carlos G.', 'Ana R.']);
    expect(list.body).toMatchObject({ ratingAverage: 4, ratingCount: 2 });

    const catalog = await request(server())
      .get('/api/v1/public/establishments')
      .query({ city: CITY, pageSize: 48 })
      .set('Origin', ORIGIN)
      .expect(200);
    const slugs = catalog.body.items.map((item: { slug: string }) => item.slug);
    expect(slugs).toEqual([reviewed.slug, unreviewed.slug]);
    expect(catalog.body.items[0]).toMatchObject({
      slug: reviewed.slug,
      ratingAverage: 4,
      ratingCount: 2,
    });
    expect(catalog.body.items[1]).toMatchObject({
      slug: unreviewed.slug,
      ratingAverage: null,
      ratingCount: 0,
    });
  });

  it('valida las estrellas y el largo del comentario', async () => {
    for (const rating of [0, 6, 3.5]) {
      const response = await saveReview(playerA, reviewed.id, { rating });
      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    }

    const longComment = await saveReview(playerA, reviewed.id, {
      rating: 4,
      comment: 'x'.repeat(1001),
    });
    expect(longComment.status).toBe(400);
  });

  it('una sede inactiva responde 404 y no se puede calificar', async () => {
    const list = await publicReviews(inactive.slug).expect(404);
    expect(list.body.code).toBe('ESTABLISHMENT_NOT_FOUND');

    const saved = await saveReview(playerA, inactive.id, { rating: 5 }).expect(
      404,
    );
    expect(saved.body.code).toBe('ESTABLISHMENT_NOT_FOUND');
  });

  it('las rutas propias exigen sesión', async () => {
    await request(server())
      .get(`/api/v1/me/establishments/${reviewed.id}/review`)
      .set('Origin', ORIGIN)
      .expect(401);

    await request(server())
      .put(`/api/v1/me/establishments/${reviewed.id}/review`)
      .set('Origin', ORIGIN)
      .send({ rating: 5 })
      .expect(401);
  });
});


