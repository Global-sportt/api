import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  BookingStatus,
  CompetitionModality,
  CompetitionStatus,
  EstablishmentStatus,
  PaymentMethod,
  RegistrationStatus,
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
import {
  E2E_AUTHOR_ANA,
  E2E_AUTHOR_CARLOS,
  E2E_BOOKING_CODE_PREFIX,
  E2E_BOOKING_ENDS_AT,
  E2E_BOOKING_STARTS_AT,
  E2E_BOOKING_TOTAL_MINOR,
  E2E_CURRENCY,
  E2E_INVALID_RATINGS,
  E2E_ORIGIN,
  E2E_PLAYER_ANA,
  E2E_PLAYER_CARLOS,
  E2E_PLAYER_DIANA,
  E2E_PLAYER_EVA,
  E2E_PUBLIC_ESTABLISHMENTS_PATH,
  E2E_PUBLIC_PAGE_SIZE,
  E2E_REVIEW_COMMENT,
  E2E_REVIEW_COMMENT_PADDED,
  E2E_REVIEW_SECOND_COMMENT,
  E2E_REVIEW_TOO_LONG_COMMENT,
  E2E_REVIEWS_ADDRESS,
  E2E_REVIEWS_CITY,
  E2E_REVIEWS_NAME_PREFIX,
  E2E_REVIEWS_SLUG_PREFIX,
  E2E_REVIEWS_SPACE_NAME,
  E2E_REVIEWS_SPACE_SLUG_PREFIX,
  E2E_REVIEWS_SPORT,
  E2E_REVIEWS_VENUE_LABELS,
  E2E_VENUE_TIMEZONE,
  e2eEmail,
  e2eSuffix,
  type E2ePlayer,
} from './support/e2e-fixtures';
import { withBearer } from './support/e2e-request';

jest.setTimeout(90_000);

/**
 * Calificaciones y reseñas de sede (HTTP e2e).
 *
 * Las fixtures se crean con Prisma para no depender del flujo de reservas: lo
 * que se prueba es la elegibilidad (reserva completada), la unicidad de la
 * reseña por persona y sede, el promedio publicado y que el catálogo recomiende
 * primero las sedes mejor calificadas.
 */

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
let playerD: FixtureUser;
/** Fixtures creadas por la corrida: se borran para no ensuciar la base. */
const establishmentIds: string[] = [];
const userIds: string[] = [];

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
  return withBearer(builder, user.token);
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

/**
 * Convierte una reserva en bloqueo de calendario de un partido: competición
 * publicada en la sede, dos inscripciones confirmadas, el partido y su fila en
 * `match_schedules` (relación 1:1 con la reserva que lo ocupa).
 */
async function linkMatchSchedule(input: {
  bookingId: string;
  spaceId: string;
  playerId: string;
  rivalId: string;
  name: string;
}): Promise<void> {
  const sport = await prisma.sport.findFirstOrThrow({
    where: { code: E2E_REVIEWS_SPORT },
    select: { id: true },
  });
  const competition = await prisma.competition.create({
    data: {
      establishmentId: reviewed.id,
      sportId: sport.id,
      name: input.name,
      modality: CompetitionModality.individual,
      status: CompetitionStatus.published,
      currency: E2E_CURRENCY,
    },
    select: { id: true },
  });
  const register = (userId: string) =>
    prisma.registration.create({
      data: {
        competitionId: competition.id,
        userId,
        status: RegistrationStatus.confirmed,
        currency: E2E_CURRENCY,
      },
      select: { id: true },
    });
  const home = await register(input.rivalId);
  const away = await register(input.playerId);
  const match = await prisma.match.create({
    data: {
      competitionId: competition.id,
      homeRegistrationId: home.id,
      awayRegistrationId: away.id,
    },
    select: { id: true },
  });
  await prisma.matchSchedule.create({
    data: {
      matchId: match.id,
      establishmentId: reviewed.id,
      spaceId: input.spaceId,
      bookingId: input.bookingId,
      startsAt: E2E_BOOKING_STARTS_AT,
      endsAt: E2E_BOOKING_ENDS_AT,
    },
    select: { id: true },
  });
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

    const suffix = e2eSuffix();

    const createEstablishment = async (
      label: string,
      status: EstablishmentStatus,
    ) => {
      const created = await prisma.establishment.create({
        data: {
          name: `${E2E_REVIEWS_NAME_PREFIX} ${label}`,
          slug: `${E2E_REVIEWS_SLUG_PREFIX}-${label}-${suffix}`,
          timezone: E2E_VENUE_TIMEZONE,
          currency: E2E_CURRENCY,
          city: E2E_REVIEWS_CITY,
          address: E2E_REVIEWS_ADDRESS,
          status,
        },
        select: { id: true, slug: true },
      });
      establishmentIds.push(created.id);
      return created;
    };

    reviewed = await createEstablishment(
      E2E_REVIEWS_VENUE_LABELS.reviewed,
      EstablishmentStatus.active,
    );
    unreviewed = await createEstablishment(
      E2E_REVIEWS_VENUE_LABELS.unreviewed,
      EstablishmentStatus.active,
    );
    inactive = await createEstablishment(
      E2E_REVIEWS_VENUE_LABELS.inactive,
      EstablishmentStatus.suspended,
    );

    const space = await prisma.space.create({
      data: {
        establishmentId: reviewed.id,
        name: E2E_REVIEWS_SPACE_NAME,
        slug: `${E2E_REVIEWS_SPACE_SLUG_PREFIX}-${suffix}`,
        sport: E2E_REVIEWS_SPORT,
        slotMinutes: 60,
        bufferMinutes: 0,
      },
      select: { id: true },
    });

    const createPlayer = async (player: E2ePlayer): Promise<FixtureUser> => {
      const email = e2eEmail(E2E_REVIEWS_SLUG_PREFIX, player.label, suffix);
      const user = await prisma.user.create({
        data: {
          email,
          profile: {
            create: {
              firstName: player.firstName,
              lastName: player.lastName,
            },
          },
        },
        select: { id: true },
      });
      userIds.push(user.id);
      return { id: user.id, email, token: tokenFor(user.id) };
    };

    playerA = await createPlayer(E2E_PLAYER_ANA);
    playerB = await createPlayer(E2E_PLAYER_CARLOS);
    playerC = await createPlayer(E2E_PLAYER_DIANA);

    const createBooking = (playerId: string, status: BookingStatus) =>
      prisma.booking.create({
        data: {
          publicCode: `${E2E_BOOKING_CODE_PREFIX}${randomUUID()
            .replace(/-/g, '')
            .slice(0, 18)
            .toUpperCase()}`,
          establishmentId: reviewed.id,
          spaceId: space.id,
          playerId,
          createdByUserId: playerId,
          startsAt: E2E_BOOKING_STARTS_AT,
          endsAt: E2E_BOOKING_ENDS_AT,
          status,
          paymentMethod: PaymentMethod.card,
          totalMinor: E2E_BOOKING_TOTAL_MINOR,
          currency: E2E_CURRENCY,
        },
        select: { id: true },
      });

    await createBooking(playerA.id, BookingStatus.completed);
    await createBooking(playerB.id, BookingStatus.completed);
    // Una reserva cancelada no habilita la reseña.
    await createBooking(playerC.id, BookingStatus.cancelled);

    playerD = await createPlayer(E2E_PLAYER_EVA);
    // Un bloqueo de calendario es la reserva con la que el gestor ocupa la
    // cancha para un partido, no algo que la persona haya jugado: aunque llegue
    // a `completed` no habilita la reseña.
    const blockedBooking = await createBooking(
      playerD.id,
      BookingStatus.completed,
    );
    await linkMatchSchedule({
      bookingId: blockedBooking.id,
      spaceId: space.id,
      playerId: playerD.id,
      rivalId: playerA.id,
      name: `${E2E_REVIEWS_NAME_PREFIX} copa ${suffix}`,
    });
  });

  afterAll(async () => {
    // Las sedes arrastran en cascada sus canchas, reservas y reseñas; las
    // personas se borran después. El cierre de la aplicación va en `finally`
    // para liberar recursos aunque la limpieza falle.
    try {
      if (prisma) {
        if (establishmentIds.length > 0) {
          await prisma.establishment.deleteMany({
            where: { id: { in: establishmentIds } },
          });
        }
        if (userIds.length > 0) {
          await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        }
      }
    } finally {
      await app?.close();
    }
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
      .set('Origin', E2E_ORIGIN)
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
      comment: E2E_REVIEW_COMMENT_PADDED,
    }).expect(200);

    expect(saved.body).toMatchObject({
      review: {
        rating: 5,
        comment: E2E_REVIEW_COMMENT,
        authorName: E2E_AUTHOR_ANA,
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
      comment: E2E_REVIEW_COMMENT,
      authorName: E2E_AUTHOR_ANA,
    });
    expect(list.body).toMatchObject({ ratingAverage: 5, ratingCount: 1 });
    expect(JSON.stringify(list.body)).not.toContain(playerA.email);

    const detail = await request(server())
      .get(`/api/v1/public/establishments/${reviewed.slug}`)
      .set('Origin', E2E_ORIGIN)
      .expect(200);
    expect(detail.body).toMatchObject({ ratingAverage: 5, ratingCount: 1 });
  });

  it('volver a calificar actualiza la misma reseña y recalcula el promedio', async () => {
    const updated = await saveReview(playerA, reviewed.id, { rating: 3 }).expect(
      200,
    );

    expect(updated.body).toMatchObject({
      review: { rating: 3, comment: null, authorName: E2E_AUTHOR_ANA },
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
      comment: E2E_REVIEW_SECOND_COMMENT,
    }).expect(200);
    expect(saved.body).toMatchObject({
      review: { rating: 5, authorName: E2E_AUTHOR_CARLOS },
      ratingAverage: 4,
      ratingCount: 2,
    });

    const list = await publicReviews(reviewed.slug).expect(200);
    expect(
      list.body.items.map((item: { authorName: string }) => item.authorName),
    ).toEqual([E2E_AUTHOR_CARLOS, E2E_AUTHOR_ANA]);
    expect(list.body).toMatchObject({ ratingAverage: 4, ratingCount: 2 });

    const catalog = await request(server())
      .get(E2E_PUBLIC_ESTABLISHMENTS_PATH)
      .query({ city: E2E_REVIEWS_CITY, pageSize: E2E_PUBLIC_PAGE_SIZE })
      .set('Origin', E2E_ORIGIN)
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

  it('una reserva completada en otra sede no habilita la reseña', async () => {
    const refused = await saveReview(playerA, unreviewed.id, {
      rating: 5,
    }).expect(403);
    expect(refused.body.code).toBe('REVIEW_NOT_ELIGIBLE');

    const list = await publicReviews(unreviewed.slug).expect(200);
    expect(list.body).toMatchObject({ ratingAverage: null, ratingCount: 0 });
  });

  it('un bloqueo de calendario completado no habilita la reseña', async () => {
    const refused = await saveReview(playerD, reviewed.id, {
      rating: 5,
    }).expect(403);
    expect(refused.body.code).toBe('REVIEW_NOT_ELIGIBLE');

    const own = await withUser(
      request(server()).get(`/api/v1/me/establishments/${reviewed.id}/review`),
      playerD,
    ).expect(200);
    expect(own.body).toMatchObject({ review: null, canReview: false });

    // El promedio publicado no se movió con el intento del bloqueo.
    const list = await publicReviews(reviewed.slug).expect(200);
    expect(list.body).toMatchObject({ ratingAverage: 4, ratingCount: 2 });
  });

  it('valida las estrellas y el largo del comentario', async () => {
    for (const rating of E2E_INVALID_RATINGS) {
      const response = await saveReview(playerA, reviewed.id, { rating });
      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    }

    const longComment = await saveReview(playerA, reviewed.id, {
      rating: 4,
      comment: E2E_REVIEW_TOO_LONG_COMMENT,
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
      .set('Origin', E2E_ORIGIN)
      .expect(401);

    await request(server())
      .put(`/api/v1/me/establishments/${reviewed.id}/review`)
      .set('Origin', E2E_ORIGIN)
      .send({ rating: 5 })
      .expect(401);
  });
});


