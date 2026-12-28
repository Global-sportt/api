import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { EstablishmentStatus, GeocodingStatus } from '@prisma/client';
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
import { geocodingQueryHash } from '@/modules/geocoding/geocoding-query';
import { PrismaService } from '@/prisma/prisma.service';
import {
  E2E_CITY_FAR_POINT,
  E2E_CURRENCY,
  E2E_NEAR_HIGH_POINT,
  E2E_NEAR_LOW_POINT,
  E2E_NOWHERE_POINT,
  E2E_ORIGIN,
  E2E_OTHER_CITY_POINT,
  E2E_RECO_ADDRESS_PREFIX,
  E2E_RECO_ADDRESS_SUFFIX,
  E2E_RECO_CITY_PREFIX,
  E2E_RECO_EMPTY_CITY_PREFIX,
  E2E_RECO_NAME_PREFIX,
  E2E_RECO_OTHER_CITY_PREFIX,
  E2E_RECO_PROFILE,
  E2E_RECO_QUERIES,
  E2E_RECO_RATINGS,
  E2E_RECO_SLUG_PREFIX,
  E2E_RECO_USER_LABELS,
  E2E_RECO_VENUE_LABELS,
  E2E_USER_POINT,
  E2E_VENUE_TIMEZONE,
  e2eEmail,
  e2eSuffix,
  pointQuery,
} from './support/e2e-fixtures';
import { withBearer } from './support/e2e-request';

jest.setTimeout(90_000);

/**
 * Sedes recomendadas para el usuario autenticado (`GET /api/v1/me/venues`).
 *
 * Las fixtures se crean con Prisma porque lo que se prueba es el armado del
 * feed: cercanas primero, si no hay ubicación (o nada cerca) la ciudad de
 * registro del perfil, y siempre ordenado de la mejor a la peor calificada.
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
  token: string;
}

interface FixtureVenue {
  id: string;
  name: string;
}

let app: INestApplication;
let prisma: PrismaService;
let homeCity: string;
let otherCity: string;
let nearHigh: FixtureVenue;
let nearLow: FixtureVenue;
let cityFar: FixtureVenue;
let outOfCity: FixtureVenue;
let suspended: FixtureVenue;
let withCity: FixtureUser;
let withoutCity: FixtureUser;
let withEmptyCity: FixtureUser;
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

function feed(user: FixtureUser, query = '') {
  return withBearer(
    request(server()).get(`/api/v1/me/venues${query}`),
    user.token,
  );
}

function ids(body: { items: Array<{ id: string }> }): string[] {
  return body.items.map((item) => item.id);
}

describe('Sedes recomendadas para mí (HTTP e2e)', () => {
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
    homeCity = `${E2E_RECO_CITY_PREFIX} ${suffix}`;
    otherCity = `${E2E_RECO_OTHER_CITY_PREFIX} ${suffix}`;

    const createVenue = async (
      label: string,
      city: string,
      point: { latitude: number; longitude: number },
      status: EstablishmentStatus = EstablishmentStatus.active,
    ): Promise<FixtureVenue> => {
      const address = `${E2E_RECO_ADDRESS_PREFIX} ${label} ${E2E_RECO_ADDRESS_SUFFIX}`;
      const created = await prisma.establishment.create({
        data: {
          name: `${E2E_RECO_NAME_PREFIX} ${label} ${suffix}`,
          slug: `${E2E_RECO_SLUG_PREFIX}-${label}-${suffix}`,
          timezone: E2E_VENUE_TIMEZONE,
          currency: E2E_CURRENCY,
          city,
          address,
          status,
          latitude: point.latitude,
          longitude: point.longitude,
          geocodingStatus: GeocodingStatus.ok,
          geocodingQueryHash: geocodingQueryHash(address, city),
        },
        select: { id: true, name: true },
      });
      establishmentIds.push(created.id);
      return created;
    };

    nearHigh = await createVenue(
      E2E_RECO_VENUE_LABELS.nearHigh,
      homeCity,
      E2E_NEAR_HIGH_POINT,
    );
    nearLow = await createVenue(
      E2E_RECO_VENUE_LABELS.nearLow,
      homeCity,
      E2E_NEAR_LOW_POINT,
    );
    cityFar = await createVenue(
      E2E_RECO_VENUE_LABELS.cityFar,
      homeCity,
      E2E_CITY_FAR_POINT,
    );
    outOfCity = await createVenue(
      E2E_RECO_VENUE_LABELS.outOfCity,
      otherCity,
      E2E_OTHER_CITY_POINT,
    );
    suspended = await createVenue(
      E2E_RECO_VENUE_LABELS.suspended,
      homeCity,
      E2E_NEAR_HIGH_POINT,
      EstablishmentStatus.suspended,
    );

    const createUser = async (
      label: string,
      residenceCity?: string,
    ): Promise<FixtureUser> => {
      const user = await prisma.user.create({
        data: {
          email: e2eEmail(E2E_RECO_SLUG_PREFIX, label, suffix),
          profile: {
            create: { ...E2E_RECO_PROFILE, residenceCity },
          },
        },
        select: { id: true },
      });
      userIds.push(user.id);
      return { id: user.id, token: tokenFor(user.id) };
    };

    withCity = await createUser(E2E_RECO_USER_LABELS.withCity, homeCity);
    withoutCity = await createUser(E2E_RECO_USER_LABELS.withoutCity);
    withEmptyCity = await createUser(
      E2E_RECO_USER_LABELS.withEmptyCity,
      `${E2E_RECO_EMPTY_CITY_PREFIX} ${suffix}`,
    );

    const rater = await createUser(E2E_RECO_USER_LABELS.rater);
    const secondRater = await createUser(E2E_RECO_USER_LABELS.secondRater);
    const rate = (
      establishmentId: string,
      authorId: string,
      rating: number,
    ) =>
      prisma.establishmentReview.create({
        data: { establishmentId, authorId, rating },
        select: { id: true },
      });

    // 4.5 estrellas para la mejor calificada de la ciudad.
    await rate(nearHigh.id, rater.id, E2E_RECO_RATINGS.nearHighFirst);
    await rate(nearHigh.id, secondRater.id, E2E_RECO_RATINGS.nearHighSecond);
    await rate(nearLow.id, rater.id, E2E_RECO_RATINGS.nearLow);
    await rate(outOfCity.id, rater.id, E2E_RECO_RATINGS.outOfCity);
  });

  afterAll(async () => {
    // Las sedes arrastran en cascada sus canchas y reseñas; las personas se
    // borran después. El cierre de la aplicación va en `finally` para liberar
    // recursos aunque la limpieza falle.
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

  it('exige sesión y rechaza coordenadas a medias o radios fuera de rango', async () => {
    await request(server())
      .get('/api/v1/me/venues')
      .set('Origin', E2E_ORIGIN)
      .expect(401);


    await feed(withCity, E2E_RECO_QUERIES.partialCoordinates).expect(400);
    await feed(withCity, E2E_RECO_QUERIES.radiusZero).expect(400);
    await feed(withCity, E2E_RECO_QUERIES.radiusTooWide).expect(400);
    await feed(withCity, E2E_RECO_QUERIES.pageSizeTooBig).expect(400);
  });

  it('sin ubicación muestra las sedes de la ciudad de registro, de la mejor a la peor calificada', async () => {
    const response = await feed(withCity).expect(200);

    expect(response.body).toMatchObject({
      scope: 'city',
      residenceCity: homeCity,
      radiusKm: null,
      page: 1,
      pageSize: 12,
      total: 3,
      totalPages: 1,
    });
    expect(ids(response.body)).toEqual([nearHigh.id, nearLow.id, cityFar.id]);
    expect(
      response.body.items.map(
        (item: { ratingAverage: number | null }) => item.ratingAverage,
      ),
    ).toEqual([4.5, 2, null]);
    expect(
      response.body.items.every(
        (item: { distanceKm: number | null }) => item.distanceKm === null,
      ),
    ).toBe(true);
    expect(ids(response.body)).not.toContain(suspended.id);
  });

  it('con ubicación muestra solo las sedes dentro del radio, con su distancia', async () => {
    const response = await feed(
      withCity,
      pointQuery(E2E_USER_POINT, 'radiusKm=5'),
    ).expect(200);

    expect(response.body).toMatchObject({
      scope: 'nearby',
      residenceCity: null,
      radiusKm: 5,
      total: 3,
    });
    expect(ids(response.body)).toEqual([
      nearHigh.id,
      outOfCity.id,
      nearLow.id,
    ]);

    for (const item of response.body.items) {
      expect(item.distanceKm).toEqual(expect.any(Number));
      expect(item.distanceKm).toBeLessThanOrEqual(5);
    }
  });

  it('sin radio usa 25 km por defecto', async () => {
    const response = await feed(
      withCity,
      pointQuery(E2E_USER_POINT),
    ).expect(200);

    expect(response.body).toMatchObject({
      scope: 'nearby',
      radiusKm: 25,
      total: 4,
    });
    expect(ids(response.body)).toEqual([
      nearHigh.id,
      outOfCity.id,
      nearLow.id,
      cityFar.id,
    ]);
  });

  it('si no hay ninguna sede cerca cae a la ciudad de registro', async () => {
    const response = await feed(
      withCity,
      pointQuery(E2E_NOWHERE_POINT, 'radiusKm=5'),
    ).expect(200);

    expect(response.body).toMatchObject({
      scope: 'city',
      residenceCity: homeCity,
      radiusKm: null,
      total: 3,
    });
    expect(ids(response.body)).toEqual([nearHigh.id, nearLow.id, cityFar.id]);
  });

  it('pagina el feed ya ordenado', async () => {
    const response = await feed(
      withCity,
      pointQuery(E2E_USER_POINT, 'page=2&pageSize=2'),
    ).expect(200);

    expect(response.body).toMatchObject({
      scope: 'nearby',
      page: 2,
      pageSize: 2,
      total: 4,
      totalPages: 2,
    });
    expect(ids(response.body)).toEqual([nearLow.id, cityFar.id]);
  });

  it('sin ciudad registrada muestra todas las sedes activas ordenadas por calificación', async () => {
    const response = await feed(withoutCity).expect(200);

    expect(response.body).toMatchObject({
      scope: 'all',
      residenceCity: null,
      radiusKm: null,
    });
    expect(response.body.total).toBeGreaterThanOrEqual(4);
    expect(ids(response.body)).not.toContain(suspended.id);

    const ratings: Array<number | null> = response.body.items.map(
      (item: { ratingAverage: number | null }) => item.ratingAverage,
    );
    const rated = ratings.filter((value): value is number => value !== null);
    expect(rated).toEqual([...rated].sort((left, right) => right - left));

    const firstUnrated = ratings.indexOf(null);
    if (firstUnrated >= 0) {
      expect(ratings.slice(firstUnrated).every((value) => value === null)).toBe(
        true,
      );
    }
  });

  it('con ciudad registrada sin sedes activas muestra todas', async () => {
    const response = await feed(withEmptyCity).expect(200);

    expect(response.body).toMatchObject({
      scope: 'all',
      residenceCity: null,
      radiusKm: null,
    });
    expect(response.body.total).toBeGreaterThanOrEqual(4);
  });
});
