import { EstablishmentStatus } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import { VenueRecommendationsService } from '@/modules/venue-recommendations/venue-recommendations.service';
import { venueIds } from '../establishments/mocks/venue-summary-fixtures';
import {
  ALL_FEED_IDS,
  BORDER_RADIUS_KM,
  BORDER_RADIUS_PUBLISHED_KM,
  BORDER_RADIUS_VENUE_ID,
  BORDER_RADIUS_VENUES,
  BORDER_RADIUS_WIDER_KM,
  CATALOG_VENUES,
  CITY_FEED_IDS,
  CITY_FEED_PAGE_TWO_IDS,
  CITY_FEED_TOTAL_PAGES,
  CITY_WITHOUT_VENUES,
  EMPTY_PAGE,
  FAR_POINT,
  HOME_CITY,
  HOME_POINT,
  INVALID_QUERY_ERROR,
  NEARBY_DEFAULT_FEED_IDS,
  NEARBY_FEED_IDS,
  NEAR_HIGH_DISTANCE_KM,
  NEAR_HIGH_RATING,
  PAGE_DEFAULT,
  PAGE_SIZE_DEFAULT,
  RADIUS_DEFAULT_KM,
  RADIUS_REQUESTED_KM,
  SCOPE_ALL,
  SCOPE_CITY,
  SCOPE_NEARBY,
  SECOND_PAGE_QUERY,
  USER_ID,
  profileRow,
  ratingRows,
  venueRows,
  type CatalogVenue,
} from './mocks/venue-recommendation-fixtures';

function build(
  options: { residenceCity?: string | null; venues?: CatalogVenue[] } = {},
) {
  const venues = options.venues ?? CATALOG_VENUES;
  const prisma = {
    establishment: {
      findMany: jest.fn().mockResolvedValue(venueRows(venues)),
    },
    profile: {
      findUnique: jest.fn().mockResolvedValue(profileRow(options.residenceCity)),
    },
    establishmentReview: {
      groupBy: jest.fn().mockResolvedValue(ratingRows(venues)),
    },
  };

  return {
    service: new VenueRecommendationsService(
      prisma as unknown as PrismaService,
    ),
    prisma,
  };
}

describe('VenueRecommendationsService.listForUser', () => {
  it('sin ubicación usa la ciudad de registro y ordena por calificación', async () => {
    const { service, prisma } = build();

    const feed = await service.listForUser(USER_ID);

    expect(feed).toMatchObject({
      scope: SCOPE_CITY,
      residenceCity: HOME_CITY,
      radiusKm: null,
      page: PAGE_DEFAULT,
      pageSize: PAGE_SIZE_DEFAULT,
      total: CITY_FEED_IDS.length,
      totalPages: Math.ceil(CITY_FEED_IDS.length / PAGE_SIZE_DEFAULT),
    });
    expect(venueIds(feed.items)).toEqual(CITY_FEED_IDS);
    expect(prisma.profile.findUnique).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      select: { residenceCity: true },
    });
    expect(prisma.establishment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: EstablishmentStatus.active },
      }),
    );
  });

  it('con ubicación publica las sedes dentro del radio con su distancia', async () => {
    const { service } = build();

    const feed = await service.listForUser(USER_ID, {
      ...HOME_POINT,
      radiusKm: RADIUS_REQUESTED_KM,
    });

    expect(feed).toMatchObject({
      scope: SCOPE_NEARBY,
      residenceCity: null,
      radiusKm: RADIUS_REQUESTED_KM,
      total: NEARBY_FEED_IDS.length,
    });
    expect(venueIds(feed.items)).toEqual(NEARBY_FEED_IDS);
    expect(feed.items.map((item) => item.distanceKm)).toEqual(
      NEARBY_FEED_IDS.map(() => expect.any(Number)),
    );
    expect(feed.items[0].distanceKm).toBeCloseTo(NEAR_HIGH_DISTANCE_KM, 1);
    expect(feed.items[0].ratingAverage).toBe(NEAR_HIGH_RATING.average);
    expect(feed.items[0].ratingCount).toBe(NEAR_HIGH_RATING.count);
  });

  it('una sede apenas fuera del radio no entra aunque su distancia publicada se redondee', async () => {
    const { service } = build({ venues: BORDER_RADIUS_VENUES });

    const excluded = await service.listForUser(USER_ID, {
      ...HOME_POINT,
      radiusKm: BORDER_RADIUS_KM,
    });

    expect(excluded).toMatchObject({
      scope: SCOPE_CITY,
      residenceCity: HOME_CITY,
      radiusKm: null,
    });
    expect(venueIds(excluded.items)).toEqual([BORDER_RADIUS_VENUE_ID]);
    expect(excluded.items[0].distanceKm).toBe(BORDER_RADIUS_PUBLISHED_KM);

    const included = await service.listForUser(USER_ID, {
      ...HOME_POINT,
      radiusKm: BORDER_RADIUS_WIDER_KM,
    });

    expect(included).toMatchObject({
      scope: SCOPE_NEARBY,
      residenceCity: null,
      radiusKm: BORDER_RADIUS_WIDER_KM,
    });
    expect(venueIds(included.items)).toEqual([BORDER_RADIUS_VENUE_ID]);
    expect(included.items[0].distanceKm).toBe(BORDER_RADIUS_PUBLISHED_KM);
  });

  it('aplica el radio por defecto cuando no se pide otro', async () => {
    const { service } = build();

    const feed = await service.listForUser(USER_ID, HOME_POINT);

    expect(feed.scope).toBe(SCOPE_NEARBY);
    expect(feed.radiusKm).toBe(RADIUS_DEFAULT_KM);
    expect(venueIds(feed.items)).toEqual(NEARBY_DEFAULT_FEED_IDS);
  });

  it('sin ninguna sede dentro del radio cae a la ciudad de registro', async () => {
    const { service } = build();

    const feed = await service.listForUser(USER_ID, {
      ...FAR_POINT,
      radiusKm: RADIUS_REQUESTED_KM,
    });

    expect(feed).toMatchObject({
      scope: SCOPE_CITY,
      residenceCity: HOME_CITY,
      radiusKm: null,
    });
    expect(venueIds(feed.items)).toEqual(CITY_FEED_IDS);
  });

  it('sin ciudad registrada devuelve todas las sedes activas', async () => {
    const { service } = build({ residenceCity: null });

    const feed = await service.listForUser(USER_ID);

    expect(feed).toMatchObject({
      scope: SCOPE_ALL,
      residenceCity: null,
      radiusKm: null,
      total: ALL_FEED_IDS.length,
    });
    expect(venueIds(feed.items)).toEqual(ALL_FEED_IDS);
  });

  it('si la ciudad registrada no tiene sedes devuelve todas', async () => {
    const { service } = build({ residenceCity: CITY_WITHOUT_VENUES });

    const feed = await service.listForUser(USER_ID);

    expect(feed).toMatchObject({
      scope: SCOPE_ALL,
      residenceCity: null,
    });
    expect(feed.total).toBe(ALL_FEED_IDS.length);
  });

  it('ignora el radio cuando el cliente no comparte su ubicación', async () => {
    const { service } = build();

    const feed = await service.listForUser(USER_ID, {
      radiusKm: RADIUS_REQUESTED_KM,
    });

    expect(feed).toMatchObject({ scope: SCOPE_CITY, radiusKm: null });
  });

  it('pagina el resultado ya ordenado', async () => {
    const { service } = build();

    const feed = await service.listForUser(USER_ID, SECOND_PAGE_QUERY);

    expect(feed).toMatchObject({
      page: SECOND_PAGE_QUERY.page,
      pageSize: SECOND_PAGE_QUERY.pageSize,
      total: CITY_FEED_IDS.length,
      totalPages: CITY_FEED_TOTAL_PAGES,
    });
    expect(venueIds(feed.items)).toEqual(CITY_FEED_PAGE_TWO_IDS);
  });

  it('sin sedes activas devuelve una página vacía', async () => {
    const { service } = build({ venues: [] });

    const feed = await service.listForUser(USER_ID);

    expect(feed).toMatchObject({
      scope: SCOPE_ALL,
      residenceCity: null,
      items: [],
      ...EMPTY_PAGE,
    });
  });

  it('rechaza latitude sin longitude', async () => {
    const { service } = build();

    await expect(
      service.listForUser(USER_ID, { latitude: HOME_POINT.latitude }),
    ).rejects.toMatchObject(INVALID_QUERY_ERROR);
  });
});
