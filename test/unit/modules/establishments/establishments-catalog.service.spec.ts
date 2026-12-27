import { EstablishmentStatus, GeocodingStatus } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import { geocodingQueryHash } from '@/modules/geocoding/geocoding-query';
import {
  EstablishmentsCatalogService,
} from '@/modules/establishments/establishments-catalog.service';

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
    name: 'Cancha principal',
    slug: 'principal',
    sport: 'futbol',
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
  const city = overrides.city === undefined ? 'Bogotá' : overrides.city;
  const address = overrides.address === undefined ? 'Calle 123' : overrides.address;
  return {
    id: 'e1',
    name: 'Cancha Norte',
    slug: 'cancha-norte',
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
    currency: 'COP',
    contactPhone: null,
    contactEmail: null,
    cancellationPolicy: null,
    usagePolicy: null,
    rules: null,
    status: EstablishmentStatus.active,
    ...overrides,
  };
}

function build(rows: VenueRow[]) {
  const prisma = {
    establishment: {
      findMany: jest.fn().mockResolvedValue(rows),
      findUnique: jest.fn(),
    },
  };
  const service = new EstablishmentsCatalogService(
    prisma as unknown as PrismaService,
  );
  return { service, prisma };
}

describe('EstablishmentsCatalogService.listPublic', () => {
  it('consulta solo sedes activas y devuelve la página con metadatos', async () => {
    const { service, prisma } = build([venue()]);

    await expect(service.listPublic({})).resolves.toEqual({
      items: [
        {
          id: 'e1',
          slug: 'cancha-norte',
          name: 'Cancha Norte',
          city: 'Bogotá',
          address: 'Calle 123',
          sports: ['futbol'],
          distanceKm: null,
          logoUrl: null,
          primaryColor: '#082b55',
          secondaryColor: null,
          bannerUrl: null,
          imageUrl: null,
          photoUrl: '/static/space-covers/futbol.jpg',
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
      venue({ id: 'bogota', city: 'Bogotá' }),
      venue({ id: 'medellin', city: 'Medellín', slug: 'medellin' }),
      venue({ id: 'padel', city: 'Bogotá', spaces: [space({ sport: 'padel' })] }),
    ]);

    await expect(service.listPublic({ city: 'bogota' })).resolves.toMatchObject({
      total: 2,
      items: [{ id: 'bogota' }, { id: 'padel' }],
    });

    const bySport = await service.listPublic({ sport: 'padel' });
    expect(bySport.items.map((item) => item.id)).toEqual(['padel']);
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
      venue({ id: 'lejos', slug: 'lejos', name: 'Lejos', latitude: 4.75 }),
      venue({ id: 'cerca', slug: 'cerca', name: 'Cerca', latitude: 4.65 }),
      venue({
        id: 'sin-punto',
        slug: 'sin-punto',
        name: 'Sin punto',
        latitude: null,
        longitude: null,
        geocodingStatus: GeocodingStatus.pending,
        geocodingQueryHash: null,
      }),
      venue({ id: 'otra-ciudad', slug: 'otra', city: 'Cali', name: 'Cali' }),
    ]);

    const page = await service.listPublic({
      latitude: 4.65,
      longitude: -74.05,
    });

    expect(page.items.map((item) => item.id)).toEqual([
      'cerca',
      'lejos',
      'sin-punto',
      'otra-ciudad',
    ]);
    expect(page.items.find((item) => item.id === 'cerca')?.distanceKm).toBe(0);
    expect(page.items.find((item) => item.id === 'sin-punto')?.distanceKm).toBeNull();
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
        id: 'foto',
        slug: 'foto',
        imageUrl: '/brands/sede.jpg',
        spaces: sinPortada,
      }),
      venue({
        id: 'logo',
        slug: 'logo',
        logoUrl: '/brands/logo.png',
        spaces: sinPortada,
      }),
    ]);

    const page = await service.listPublic({});

    // Con foto de cancha gana la cancha; sin ella, la foto de la sede; sin
    // foto de sede, el logo.
    expect(page.items.find((item) => item.id === 'foto')).toMatchObject({
      imageUrl: '/brands/sede.jpg',
      photoUrl: '/brands/sede.jpg',
    });
    expect(page.items.find((item) => item.id === 'logo')).toMatchObject({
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
            name: 'Cancha dos',
            slug: 'cancha-dos',
            sport: 'padel',
            presentationImageUrl: null,
          }),
        ],
      }),
    );

    const detail = await service.getPublicProfile('cancha-norte', {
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
      sports: ['futbol', 'padel'],
      photos: ['/static/space-covers/futbol.jpg'],
      distanceKm: 0,
    });
    expect(detail.spaces[0].operatingHours).toEqual([
      { dayOfWeek: 1, opensAtMinutes: 360, closesAtMinutes: 1320 },
    ]);
    expect(detail).not.toHaveProperty('transferKey');
    expect(detail).not.toHaveProperty('paymentReminderMessageTemplate');
  });

  it('responde 404 para una sede suspendida o inexistente', async () => {
    const { service, prisma } = build([]);
    prisma.establishment.findUnique.mockResolvedValue(
      venue({ status: EstablishmentStatus.suspended }),
    );

    await expect(service.getPublicProfile('cancha-norte')).rejects.toMatchObject({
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
      venue({ id: 'e1', city: 'Bogotá', spaces: [space({ sport: 'futbol' })] }),
      venue({
        id: 'e2',
        slug: 'e2',
        city: 'Medellín',
        spaces: [space({ sport: 'futbol' }), space({ id: 's2', sport: 'padel' })],
      }),
      venue({ id: 'e3', slug: 'e3', city: null, spaces: [space({ sport: null })] }),
    ];
    const { service, prisma } = build(rows);

    await expect(service.listPublicFilters()).resolves.toEqual({
      cities: [
        { slug: 'bogota', name: 'Bogotá', count: 1 },
        { slug: 'medellin', name: 'Medellín', count: 1 },
      ],
      sports: [
        { slug: 'futbol', name: 'futbol', count: 2 },
        { slug: 'padel', name: 'padel', count: 1 },
      ],
    });
    expect(prisma.establishment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: EstablishmentStatus.active },
      }),
    );
  });
});
