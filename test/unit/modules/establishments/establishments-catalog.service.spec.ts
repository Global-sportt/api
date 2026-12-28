import { EstablishmentStatus, GeocodingStatus } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import { geocodingQueryHash } from '@/modules/geocoding/geocoding-query';
import {
  EstablishmentsCatalogService,
} from '@/modules/establishments/establishments-catalog.service';
import {
  ADDRESS_123,
  BOGOTA_SLUG,
  CATALOG_DEFAULT_PAGE_SIZE,
  CITY,
  CLIENT_LATITUDE,
  CLIENT_LONGITUDE,
  COURT_NAME,
  COURT_SLUG,
  COURT_TWO_SLUG,
  CURRENCY,
  ESTABLISHMENT_ID,
  FAR_LATITUDE,
  FAR_NAME,
  FAR_SLUG,
  GOOD_VENUE_AVERAGE_ROUNDED,
  GOOD_VENUE_ID,
  GOOD_VENUE_NAME,
  GOOD_VENUE_RATING,
  LOGO_SLUG,
  MAIN_COURT_NAME,
  MAIN_SLUG,
  MEDELLIN_SLUG,
  NEAR_NAME,
  NEAR_SLUG,
  NO_DOT_NAME,
  NO_DOT_SLUG,
  NORTH_BANNER_PATH,
  NORTH_LOGO_PATH,
  NORTH_PHOTO_PATH,
  OTHER_CITY,
  OTHER_CITY_VENUE_ID,
  OTHER_SLUG,
  PADEL_SLUG,
  PAGED_VENUE_LABELS,
  PHOTO_SLUG,
  PRIMARY_COLOR,
  PROFILE_RATING,
  SECOND_COURT_NAME,
  SECOND_ESTABLISHMENT_SLUG,
  SECOND_SPACE_ID,
  SEDE_LOGO_PATH,
  SEDE_PHOTO_PATH,
  SOCCER_SLUG,
  SPACE_ROW_ID,
  STALE_HASH_GAMMA,
  THIRD_CITY,
  THIRD_ESTABLISHMENT_SLUG,
  TOP_VENUE_ID,
  TOP_VENUE_NAME,
  TOP_VENUE_RATING,
  UNKNOWN_VENUE_SLUG,
  UNREVIEWED_VENUE_ID,
  UNREVIEWED_VENUE_NAME,
  VENUE_DESCRIPTION,
  VENUE_TIMEZONE,
  WEEKDAY_HOURS,
  pagedVenueName,
  sportCoverPath,
} from './mocks/establishment-fixtures';


type SpaceRow = {
  id: string;
  name: string;
  slug: string;
  sport: string | null;
  presentationImageUrl: string | null;
  operatingHours: Array<{
    dayOfWeek: number;
    opensAtMinutes: number;
    closesAtMinutes: number;
  }>;
};

function space(overrides: Partial<SpaceRow> = {}): SpaceRow {
  return {
    id: SPACE_ROW_ID,
    name: MAIN_COURT_NAME,
    slug: MAIN_SLUG,
    sport: SOCCER_SLUG,
    presentationImageUrl: sportCoverPath(SOCCER_SLUG),
    operatingHours: [
      WEEKDAY_HOURS,
    ],
    ...overrides,
  };
}

type VenueRow = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  address: string | null;
  city: string | null;
  imageUrl: string | null;
  latitude: unknown;
  longitude: unknown;
  geocodingStatus: GeocodingStatus;
  geocodingQueryHash: string | null;
  logoUrl: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  bannerUrl: string | null;
  spaces: SpaceRow[];
  timezone?: string;
  currency?: string;
  contactPhone?: string | null;
  contactEmail?: string | null;
  cancellationPolicy?: string | null;
  usagePolicy?: string | null;
  rules?: string | null;
  status?: EstablishmentStatus;
};

function venue(overrides: Partial<VenueRow> = {}): VenueRow {
  const city = overrides.city === undefined ? CITY : overrides.city;
  const address = overrides.address === undefined ? ADDRESS_123 : overrides.address;
  return {
    id: ESTABLISHMENT_ID,
    name: COURT_NAME,
    slug: COURT_SLUG,
    description: VENUE_DESCRIPTION,
    address,
    city,
    imageUrl: null,
    latitude: CLIENT_LATITUDE,
    longitude: CLIENT_LONGITUDE,
    geocodingStatus: GeocodingStatus.ok,
    geocodingQueryHash:
      address && city ? geocodingQueryHash(address, city) : null,
    logoUrl: null,
    primaryColor: PRIMARY_COLOR,
    secondaryColor: null,
    bannerUrl: null,
    spaces: [space()],
    timezone: VENUE_TIMEZONE,
    currency: CURRENCY,
    contactPhone: null,
    contactEmail: null,
    cancellationPolicy: null,
    usagePolicy: null,
    rules: null,
    status: EstablishmentStatus.active,
    ...overrides,
  };
}

type RatingRow = {
  establishmentId: string;
  _avg: { rating: number | null };
  _count: { rating: number };
};

function build(rows: VenueRow[], ratings: RatingRow[] = []) {
  const prisma = {
    establishment: {
      findMany: jest.fn().mockResolvedValue(rows),
      findUnique: jest.fn(),
    },
    establishmentReview: {
      groupBy: jest.fn().mockResolvedValue(ratings),
    },
  };
  const service = new EstablishmentsCatalogService(
    prisma as unknown as PrismaService,
  );
  return { service, prisma };
}

function rating(
  establishmentId: string,
  average: number | null,
  count: number,
): RatingRow {
  return { establishmentId, _avg: { rating: average }, _count: { rating: count } };
}

describe('EstablishmentsCatalogService.listPublic', () => {
  it('consulta solo sedes activas y devuelve la página con metadatos', async () => {
    const { service, prisma } = build([venue()]);

    await expect(service.listPublic({})).resolves.toEqual({
      items: [
        {
          id: ESTABLISHMENT_ID,
          slug: COURT_SLUG,
          name: COURT_NAME,
          city: CITY,
          address: ADDRESS_123,
          sports: [SOCCER_SLUG],
          distanceKm: null,
          logoUrl: null,
          primaryColor: PRIMARY_COLOR,
          secondaryColor: null,
          bannerUrl: null,
          imageUrl: null,
          photoUrl: sportCoverPath(SOCCER_SLUG),
          ratingAverage: null,
          ratingCount: 0,
        },
      ],
      page: 1,
      pageSize: CATALOG_DEFAULT_PAGE_SIZE,
      total: 1,
      totalPages: 1,
    });
    expect(prisma.establishment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: EstablishmentStatus.active },
      }),
    );
  });

  it('filtra por ciudad en formato nombre o slug y por deporte', async () => {
    const { service } = build([
      venue({ id: BOGOTA_SLUG, city: CITY }),
      venue({ id: MEDELLIN_SLUG, city: OTHER_CITY, slug: MEDELLIN_SLUG }),
      venue({ id: PADEL_SLUG, city: CITY, spaces: [space({ sport: PADEL_SLUG })] }),
    ]);

    await expect(service.listPublic({ city: BOGOTA_SLUG })).resolves.toMatchObject({
      total: 2,
      items: [{ id: BOGOTA_SLUG }, { id: PADEL_SLUG }],
    });

    const bySport = await service.listPublic({ sport: PADEL_SLUG });
    expect(bySport.items.map((item) => item.id)).toEqual([PADEL_SLUG]);
  });

  it('pagina en el servicio y calcula totalPages', async () => {
    const rows = PAGED_VENUE_LABELS.map((id) =>
      venue({ id, slug: id, name: pagedVenueName(id) }),
    );
    const { service } = build(rows);

    const second = await service.listPublic({ page: 2, pageSize: 2 });

    expect(second).toMatchObject({ page: 2, pageSize: 2, total: 3, totalPages: 2 });
    expect(second.items.map((item) => item.id)).toEqual(
      PAGED_VENUE_LABELS.slice(2),
    );
  });

  it('ordena por ciudad y, con coordenadas, del más cercano al más lejano', async () => {
    const { service } = build([
      venue({ id: FAR_SLUG, slug: FAR_SLUG, name: FAR_NAME, latitude: FAR_LATITUDE }),
      venue({ id: NEAR_SLUG, slug: NEAR_SLUG, name: NEAR_NAME, latitude: CLIENT_LATITUDE }),
      venue({
        id: NO_DOT_SLUG,
        slug: NO_DOT_SLUG,
        name: NO_DOT_NAME,
        latitude: null,
        longitude: null,
        geocodingStatus: GeocodingStatus.pending,
        geocodingQueryHash: null,
      }),
      venue({ id: OTHER_CITY_VENUE_ID, slug: OTHER_SLUG, city: THIRD_CITY, name: THIRD_CITY }),
    ]);

    const page = await service.listPublic({
      latitude: CLIENT_LATITUDE,
      longitude: CLIENT_LONGITUDE,
    });

    expect(page.items.map((item) => item.id)).toEqual([
      NEAR_SLUG,
      FAR_SLUG,
      NO_DOT_SLUG,
      OTHER_CITY_VENUE_ID,
    ]);
    expect(page.items.find((item) => item.id === NEAR_SLUG)?.distanceKm).toBe(0);
    expect(page.items.find((item) => item.id === NO_DOT_SLUG)?.distanceKm).toBeNull();
  });

  it('recomienda primero las sedes mejor calificadas y deja al final las que no tienen reseñas', async () => {
    const { service, prisma } = build(
      [
        venue({
          id: UNREVIEWED_VENUE_ID,
          slug: UNREVIEWED_VENUE_ID,
          name: UNREVIEWED_VENUE_NAME,
        }),
        venue({ id: GOOD_VENUE_ID, slug: GOOD_VENUE_ID, name: GOOD_VENUE_NAME }),
        venue({ id: TOP_VENUE_ID, slug: TOP_VENUE_ID, name: TOP_VENUE_NAME }),
      ],
      [
        rating(GOOD_VENUE_ID, GOOD_VENUE_RATING.average, GOOD_VENUE_RATING.count),
        rating(TOP_VENUE_ID, TOP_VENUE_RATING.average, TOP_VENUE_RATING.count),
        rating(UNREVIEWED_VENUE_ID, null, 0),
      ],
    );

    const page = await service.listPublic({});

    expect(page.items.map((item) => item.id)).toEqual([
      TOP_VENUE_ID,
      GOOD_VENUE_ID,
      UNREVIEWED_VENUE_ID,
    ]);
    expect(page.items[0]).toMatchObject({
      ratingAverage: TOP_VENUE_RATING.average,
      ratingCount: TOP_VENUE_RATING.count,
    });
    expect(page.items[1]).toMatchObject({
      ratingAverage: GOOD_VENUE_AVERAGE_ROUNDED,
      ratingCount: GOOD_VENUE_RATING.count,
    });
    expect(page.items[2]).toMatchObject({ ratingAverage: null, ratingCount: 0 });
    expect(prisma.establishmentReview.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ['establishmentId'],
        where: {
          establishmentId: {
            in: [UNREVIEWED_VENUE_ID, GOOD_VENUE_ID, TOP_VENUE_ID],
          },
        },
      }),
    );
  });

  it('sin coordenadas del cliente no inventa distancias', async () => {
    const { service } = build([venue()]);
    const page = await service.listPublic({});

    expect(page.items[0].distanceKm).toBeNull();
  });

  it('si el agregado de estrellas falla publica las sedes sin calificación', async () => {
    const { service, prisma } = build([venue()]);
    prisma.establishmentReview.groupBy.mockRejectedValue(
      new Error('agregado caído'),
    );

    const page = await service.listPublic({});

    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ ratingAverage: null, ratingCount: 0 });
  });

  it('ordena por la distancia sin redondear y publica la redondeada', async () => {
    // 3,01 km y 3,04 km se publican ambos como 3 km: con el valor redondeado
    // quedarían empatados y el desempate por nombre pondría primero al más
    // lejano. El orden usa la distancia real.
    const degreesForKm = (km: number) => km / 111.19492664455873;
    const { service } = build([
      venue({
        id: 'lejos',
        slug: 'lejos',
        name: 'Alfa',
        latitude: CLIENT_LATITUDE + degreesForKm(3.04),
      }),
      venue({
        id: 'cerca',
        slug: 'cerca',
        name: 'Zeta',
        latitude: CLIENT_LATITUDE + degreesForKm(3.01),
      }),
    ]);

    const page = await service.listPublic({
      latitude: CLIENT_LATITUDE,
      longitude: CLIENT_LONGITUDE,
    });

    expect(page.items.map((item) => item.id)).toEqual(['cerca', 'lejos']);
    expect(page.items.map((item) => item.distanceKm)).toEqual([3, 3]);
  });

  it('oculta coordenadas obsoletas respecto a la dirección actual', async () => {
    const { service } = build([
      venue({ geocodingQueryHash: STALE_HASH_GAMMA }),
    ]);

    const page = await service.listPublic({});

    expect(page.items[0]).toMatchObject({ distanceKm: null });
  });

  it('la portada cae a la foto de la sede y luego al logo cuando no hay canchas', async () => {
    const sinPortada = [space({ presentationImageUrl: null })];
    const { service } = build([
      venue({
        id: PHOTO_SLUG,
        slug: PHOTO_SLUG,
        imageUrl: SEDE_PHOTO_PATH,
        spaces: sinPortada,
      }),
      venue({
        id: LOGO_SLUG,
        slug: LOGO_SLUG,
        logoUrl: SEDE_LOGO_PATH,
        spaces: sinPortada,
      }),
    ]);

    const page = await service.listPublic({});

    // Con foto de cancha gana la cancha; sin ella, la foto de la sede; sin
    // foto de sede, el logo.
    expect(page.items.find((item) => item.id === PHOTO_SLUG)).toMatchObject({
      imageUrl: SEDE_PHOTO_PATH,
      photoUrl: SEDE_PHOTO_PATH,
    });
    expect(page.items.find((item) => item.id === LOGO_SLUG)).toMatchObject({
      imageUrl: null,
      photoUrl: SEDE_LOGO_PATH,
    });
  });

  it('rechaza latitude sin longitude', async () => {
    const { service } = build([venue()]);

    await expect(service.listPublic({ latitude: CLIENT_LATITUDE })).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
  });
});

describe('EstablishmentsCatalogService.getPublicProfile', () => {
  it('devuelve branding, fotos, horarios y no datos privados', async () => {
    const { service, prisma } = build([]);
    prisma.establishment.findUnique.mockResolvedValue(
      venue({
        logoUrl: NORTH_LOGO_PATH,
        bannerUrl: NORTH_BANNER_PATH,
        imageUrl: NORTH_PHOTO_PATH,
        spaces: [
          space(),
          space({
            id: SECOND_SPACE_ID,
            name: SECOND_COURT_NAME,
            slug: COURT_TWO_SLUG,
            sport: PADEL_SLUG,
            presentationImageUrl: null,
          }),
        ],
      }),
    );

    const detail = await service.getPublicProfile(COURT_SLUG, {
      latitude: CLIENT_LATITUDE,
      longitude: CLIENT_LONGITUDE,
    });

    expect(detail).toMatchObject({
      id: ESTABLISHMENT_ID,
      logoUrl: NORTH_LOGO_PATH,
      bannerUrl: NORTH_BANNER_PATH,
      imageUrl: NORTH_PHOTO_PATH,
      primaryColor: PRIMARY_COLOR,
      description: VENUE_DESCRIPTION,
      sports: [SOCCER_SLUG, PADEL_SLUG],
      photos: [sportCoverPath(SOCCER_SLUG)],
      distanceKm: 0,
    });
    expect(detail.spaces[0].operatingHours).toEqual([
      WEEKDAY_HOURS,
    ]);
    expect(detail).not.toHaveProperty('transferKey');
    expect(detail).not.toHaveProperty('paymentReminderMessageTemplate');
  });

  it('publica el promedio de estrellas de la sede', async () => {
    const { service, prisma } = build([], [rating(ESTABLISHMENT_ID, PROFILE_RATING.average, PROFILE_RATING.count)]);
    prisma.establishment.findUnique.mockResolvedValue(venue());

    const detail = await service.getPublicProfile(COURT_SLUG);

    expect(detail).toMatchObject({
      ratingAverage: PROFILE_RATING.average,
      ratingCount: PROFILE_RATING.count,
    });
  });

  it('sin reseñas la ficha publica promedio nulo y conteo cero', async () => {
    const { service, prisma } = build([]);
    prisma.establishment.findUnique.mockResolvedValue(venue());

    const detail = await service.getPublicProfile(COURT_SLUG);

    expect(detail).toMatchObject({ ratingAverage: null, ratingCount: 0 });
  });

  it('si el agregado de estrellas falla la ficha sigue respondiendo sin calificación', async () => {
    const { service, prisma } = build([]);
    prisma.establishment.findUnique.mockResolvedValue(venue());
    prisma.establishmentReview.groupBy.mockRejectedValue(
      new Error('agregado caído'),
    );

    const detail = await service.getPublicProfile(COURT_SLUG);

    expect(detail).toMatchObject({
      id: ESTABLISHMENT_ID,
      ratingAverage: null,
      ratingCount: 0,
    });
  });

  it('responde 404 para una sede suspendida o inexistente', async () => {
    const { service, prisma } = build([]);
    prisma.establishment.findUnique.mockResolvedValue(
      venue({ status: EstablishmentStatus.suspended }),
    );

    await expect(service.getPublicProfile(COURT_SLUG)).rejects.toMatchObject({
      status: 404,
      code: 'ESTABLISHMENT_NOT_FOUND',
    });

    prisma.establishment.findUnique.mockResolvedValue(null);
    await expect(service.getPublicProfile(UNKNOWN_VENUE_SLUG)).rejects.toMatchObject({
      status: 404,
      code: 'ESTABLISHMENT_NOT_FOUND',
    });
  });
});

describe('EstablishmentsCatalogService.listPublicFilters', () => {
  it('agrupa ciudades y deportes de sedes activas con su conteo', async () => {
    const rows = [
      venue({ id: ESTABLISHMENT_ID, city: CITY, spaces: [space({ sport: SOCCER_SLUG })] }),
      venue({
        id: SECOND_ESTABLISHMENT_SLUG,
        slug: SECOND_ESTABLISHMENT_SLUG,
        city: OTHER_CITY,
        spaces: [space({ sport: SOCCER_SLUG }), space({ id: SECOND_SPACE_ID, sport: PADEL_SLUG })],
      }),
      venue({ id: THIRD_ESTABLISHMENT_SLUG, slug: THIRD_ESTABLISHMENT_SLUG, city: null, spaces: [space({ sport: null })] }),
    ];
    const { service, prisma } = build(rows);

    await expect(service.listPublicFilters()).resolves.toEqual({
      cities: [
        { slug: BOGOTA_SLUG, name: CITY, count: 1 },
        { slug: MEDELLIN_SLUG, name: OTHER_CITY, count: 1 },
      ],
      sports: [
        { slug: SOCCER_SLUG, name: SOCCER_SLUG, count: 2 },
        { slug: PADEL_SLUG, name: PADEL_SLUG, count: 1 },
      ],
    });
    expect(prisma.establishment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: EstablishmentStatus.active },
      }),
    );
  });
});
