import { EstablishmentStatus, GeocodingStatus } from '@prisma/client';
import request from 'supertest';
import { geocodingQueryHash } from '@/modules/geocoding/geocoding-query';
import type { PrismaService } from '@/prisma/prisma.service';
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
  E2E_RECO_QUERIES,
  E2E_RECO_RATINGS,
  E2E_RECO_SLUG_PREFIX,
  E2E_RECO_USER_LABELS,
  E2E_RECO_VENUE_LABELS,
  E2E_USER_POINT,
  E2E_VENUE_TIMEZONE,
  e2eSuffix,
  pointQuery,
} from './support/e2e-fixtures';
import { withBearer } from './support/e2e-request';
import {
  closeUsersE2eApp,
  deleteE2eAuthEvents,
  e2ePrisma,
  e2eServer,
  initUsersE2eApp,
  loginE2eUser,
  registerE2eUser,
} from './support/e2e-users-harness';

jest.setTimeout(90_000);

/**
 * Sedes recomendadas para el usuario autenticado (`GET /api/v1/me/venues`).
 *
 * Las sedes y las reseñas se crean con Prisma porque lo que se prueba es el
 * armado del feed: cercanas primero, si no hay ubicación (o nada cerca) la
 * ciudad de registro del perfil, y siempre ordenado de la mejor a la peor
 * calificada. Las personas salen del harness (`registerE2eUser`) y piden el
 * feed con un token de la app móvil (`loginE2eUser(email, 'mobile')`), que es
 * el cliente para el que existe la ruta.
 */

interface FixtureUser {
  id: string;
  token: string;
}

interface FixtureVenue {
  id: string;
  name: string;
}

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

function feed(user: FixtureUser, query = '') {
  return withBearer(
    request(e2eServer()).get(`/api/v1/me/venues${query}`),
    user.token,
  );
}

function ids(body: { items: Array<{ id: string }> }): string[] {
  return body.items.map((item) => item.id);
}

describe('Sedes recomendadas para mí (HTTP e2e)', () => {
  beforeAll(async () => {
    await initUsersE2eApp();
    prisma = e2ePrisma();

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

    /** Usuario del harness con su ciudad de registro y un token móvil. */
    const createUser = async (
      label: string,
      residenceCity: string | null = null,
    ): Promise<FixtureUser> => {
      const registered = await registerE2eUser(label);
      userIds.push(registered.userId);
      await prisma.profile.updateMany({
        where: { userId: registered.userId },
        data: { residenceCity },
      });

      const session = await loginE2eUser(registered.email, 'mobile');
      return { id: registered.userId, token: session.token };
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
          // El registro y el inicio de sesión del harness dejan filas en
          // `auth_events`; su FK hacia `users` es SET NULL, así que se borran
          // antes de las personas para no dejar rastro huérfano.
          await deleteE2eAuthEvents(userIds);
          await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        }
      }
    } finally {
      await closeUsersE2eApp();
    }
  });

  it('exige sesión y rechaza coordenadas a medias o radios fuera de rango', async () => {
    await request(e2eServer())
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
