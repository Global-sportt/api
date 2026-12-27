import { EstablishmentStatus, GeocodingStatus } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import { geocodingQueryHash } from '@/modules/geocoding/geocoding-query';
import {
  EstablishmentsCatalogService,
} from '@/modules/establishments/establishments-catalog.service';
import { ADDRESS_123, BOGOTA_SLUG, CITY, COURT_NAME, COURT_SLUG, COURT_TWO_SLUG, CURRENCY, FAR_NAME, FAR_SLUG, LOGO_SLUG, MAIN_COURT_NAME, MAIN_SLUG, MEDELLIN_SLUG, NEAR_NAME, NEAR_SLUG, NO_DOT_NAME, NO_DOT_SLUG, OTHER_CITY, OTHER_SLUG, PADEL_SLUG, PHOTO_SLUG, SECOND_COURT_NAME, SECOND_ESTABLISHMENT_SLUG, SOCCER_SLUG, THIRD_CITY, THIRD_ESTABLISHMENT_SLUG } from './mocks/establishment-fixtures';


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
    id: 's1',
    name: MAIN_COURT_NAME,
    slug: MAIN_SLUG,
    sport: SOCCER_SLUG,
    presentationImageUrl: '/static/space-covers/futbol.jpg',
    operatingHours: [
      { dayOfWeek: 1, opensAtMinutes: 360, closesAtMinutes: 1320 },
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
    id: 'e1',
    name: COURT_NAME,
    slug: COURT_SLUG,
    description: 'Sede con dos canchas.',
    address,
    city,
    imageUrl: null,
    latitude: 4.65,
    longitude: -74.05,
    geocodingStatus: GeocodingStatus.ok,
    geocodingQueryHash:
      address && city ? geocodingQueryHash(address, city) : null,
    logoUrl: null,
    primaryColor: '#082b55',
    secondaryColor: null,
    bannerUrl: null,
    spaces: [space()],
    timezone: 'America/Bogota',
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
          id: 'e1',
          slug: COURT_SLUG,
          name: COURT_NAME,
          city: CITY,
          address: ADDRESS_123,
          sports: [SOCCER_SLUG],
          distanceKm: null,
          logoUrl: null,
          primaryColor: '#082b55',
          secondaryColor: null,
          bannerUrl: null,
          imageUrl: null,
          photoUrl: '/static/space-covers/futbol.jpg',
          ratingAverage: null,
          ratingCount: 0,
        },
      ],
      page: 1,
      pageSize: 12,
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
    const rows = ['a', 'b', 'c'].map((id) =>
      venue({ id, slug: id, name: `Sede ${id}` }),
    );
    const { service } = build(rows);

    const second = await service.listPublic({ page: 2, pageSize: 2 });

    expect(second).toMatchObject({ page: 2, pageSize: 2, total: 3, totalPages: 2 });
    expect(second.items.map((item) => item.id)).toEqual(['c']);
  });

  it('ordena por ciudad y, con coordenadas, del más cercano al más lejano', async () => {
    const { service } = build([
      venue({ id: FAR_SLUG, slug: FAR_SLUG, name: FAR_NAME, latitude: 4.75 }),
      venue({ id: NEAR_SLUG, slug: NEAR_SLUG, name: NEAR_NAME, latitude: 4.65 }),
      venue({
        id: NO_DOT_SLUG,
        slug: NO_DOT_SLUG,
        name: NO_DOT_NAME,
        latitude: null,
        longitude: null,
        geocodingStatus: GeocodingStatus.pending,
        geocodingQueryHash: null,
      }),
      venue({ id: 'otra-ciudad', slug: OTHER_SLUG, city: THIRD_CITY, name: THIRD_CITY }),
    ]);

    const page = await service.listPublic({
      latitude: 4.65,
      longitude: -74.05,
    });

    expect(page.items.map((item) => item.id)).toEqual([
      NEAR_SLUG,
      FAR_SLUG,
      NO_DOT_SLUG,
      'otra-ciudad',
    ]);
    expect(page.items.find((item) => item.id === NEAR_SLUG)?.distanceKm).toBe(0);
    expect(page.items.find((item) => item.id === NO_DOT_SLUG)?.distanceKm).toBeNull();
  });

  it('recomienda primero las sedes mejor calificadas y deja al final las que no tienen reseñas', async () => {
    const { service, prisma } = build(
      [
        venue({
          id: 'sin-resenas',
          slug: 'sin-resenas',
          name: 'Sede sin reseñas',
        }),
        venue({ id: 'buena', slug: 'buena', name: 'Sede buena' }),
        venue({ id: 'excelente', slug: 'excelente', name: 'Sede excelente' }),
      ],
      [
        rating('buena', 4.25, 4),
        rating('excelente', 5, 1),
        rating('sin-resenas', null, 0),
      ],
    );

    const page = await service.listPublic({});

    expect(page.items.map((item) => item.id)).toEqual([
      'excelente',
      'buena',
      'sin-resenas',
    ]);
    expect(page.items[0]).toMatchObject({ ratingAverage: 5, ratingCount: 1 });
    expect(page.items[1]).toMatchObject({ ratingAverage: 4.3, ratingCount: 4 });
    expect(page.items[2]).toMatchObject({ ratingAverage: null, ratingCount: 0 });
    expect(prisma.establishmentReview.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ['establishmentId'],
        where: {
          establishmentId: { in: ['sin-resenas', 'buena', 'excelente'] },
        },
      }),
    );
  });

  it('sin coordenadas del cliente no inventa distancias', async () => {
    const { service } = build([venue()]);
    const page = await service.listPublic({});

    expect(page.items[0].distanceKm).toBeNull();
  });

  it('oculta coordenadas obsoletas respecto a la dirección actual', async () => {
    const { service } = build([
      venue({ geocodingQueryHash: 'c'.repeat(64) }),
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
        imageUrl: '/brands/sede.jpg',
        spaces: sinPortada,
      }),
      venue({
        id: LOGO_SLUG,
        slug: LOGO_SLUG,
        logoUrl: '/brands/logo.png',
        spaces: sinPortada,
      }),
    ]);

    const page = await service.listPublic({});

    // Con foto de cancha gana la cancha; sin ella, la foto de la sede; sin
    // foto de sede, el logo.
    expect(page.items.find((item) => item.id === PHOTO_SLUG)).toMatchObject({
      imageUrl: '/brands/sede.jpg',
      photoUrl: '/brands/sede.jpg',
    });
    expect(page.items.find((item) => item.id === LOGO_SLUG)).toMatchObject({
      imageUrl: null,
      photoUrl: '/brands/logo.png',
    });
  });

  it('rechaza latitude sin longitude', async () => {
    const { service } = build([venue()]);

    await expect(service.listPublic({ latitude: 4.65 })).rejects.toMatchObject({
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
        logoUrl: '/brands/norte.png',
        bannerUrl: '/brands/norte-banner.png',
        imageUrl: '/brands/norte-sede.jpg',
        spaces: [
          space(),
          space({
            id: 's2',
            name: SECOND_COURT_NAME,
            slug: COURT_TWO_SLUG,
            sport: PADEL_SLUG,
            presentationImageUrl: null,
          }),
        ],
      }),
    );

    const detail = await service.getPublicProfile(COURT_SLUG, {
      latitude: 4.65,
      longitude: -74.05,
    });

    expect(detail).toMatchObject({
      id: 'e1',
      logoUrl: '/brands/norte.png',
      bannerUrl: '/brands/norte-banner.png',
      imageUrl: '/brands/norte-sede.jpg',
      primaryColor: '#082b55',
      description: 'Sede con dos canchas.',
      sports: [SOCCER_SLUG, PADEL_SLUG],
      photos: ['/static/space-covers/futbol.jpg'],
      distanceKm: 0,
    });
    expect(detail.spaces[0].operatingHours).toEqual([
      { dayOfWeek: 1, opensAtMinutes: 360, closesAtMinutes: 1320 },
    ]);
    expect(detail).not.toHaveProperty('transferKey');
    expect(detail).not.toHaveProperty('paymentReminderMessageTemplate');
  });

  it('publica el promedio de estrellas de la sede', async () => {
    const { service, prisma } = build([], [rating('e1', 4.5, 2)]);
    prisma.establishment.findUnique.mockResolvedValue(venue());

    const detail = await service.getPublicProfile(COURT_SLUG);

    expect(detail).toMatchObject({ ratingAverage: 4.5, ratingCount: 2 });
  });

  it('sin reseñas la ficha publica promedio nulo y conteo cero', async () => {
    const { service, prisma } = build([]);
    prisma.establishment.findUnique.mockResolvedValue(venue());

    const detail = await service.getPublicProfile(COURT_SLUG);

    expect(detail).toMatchObject({ ratingAverage: null, ratingCount: 0 });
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
    await expect(service.getPublicProfile('no-existe')).rejects.toMatchObject({
      status: 404,
      code: 'ESTABLISHMENT_NOT_FOUND',
    });
  });
});

describe('EstablishmentsCatalogService.listPublicFilters', () => {
  it('agrupa ciudades y deportes de sedes activas con su conteo', async () => {
    const rows = [
      venue({ id: 'e1', city: CITY, spaces: [space({ sport: SOCCER_SLUG })] }),
      venue({
        id: SECOND_ESTABLISHMENT_SLUG,
        slug: SECOND_ESTABLISHMENT_SLUG,
        city: OTHER_CITY,
        spaces: [space({ sport: SOCCER_SLUG }), space({ id: 's2', sport: PADEL_SLUG })],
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
