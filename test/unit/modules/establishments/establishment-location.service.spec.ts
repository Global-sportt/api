import { GeocodingStatus } from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import type { GeocodingService } from '@/modules/geocoding/geocoding.service';
import type { GeocodingResult } from '@/modules/geocoding/geocoding.types';
import { geocodingQueryHash } from '@/modules/geocoding/geocoding-query';
import {
  EstablishmentLocationService,
} from '@/modules/establishments/establishment-location.service';
import {
  CITY,
  ESTABLISHMENT_ID,
  GEOCODED_LATITUDE,
  GEOCODED_LONGITUDE,
  GEOCODE_FAILED,
  GEOCODE_OK,
  GEOCODE_UNAVAILABLE,
  GEOCODED_VIEW,
  LOOKUP_FAILURE_MESSAGE,
  OTHER_ADDRESS,
  OTHER_CITY,
  STALE_HASH_BETA,
  TEST_ADDRESS,
  VENUE_LATITUDE,
  VENUE_LONGITUDE,
  WRITE_FAILURE_MESSAGE,
} from './mocks/establishment-fixtures';


const ADDRESS = TEST_ADDRESS;
const HASH = geocodingQueryHash(ADDRESS, CITY);
const STALE_HASH = STALE_HASH_BETA;

type Row = {
  id: string;
  address: string | null;
  city: string | null;
  latitude: unknown;
  longitude: unknown;
  geocodingStatus: GeocodingStatus;
  geocodingQueryHash: string | null;
};

function row(overrides: Partial<Row> = {}): Row {
  return {
    id: ESTABLISHMENT_ID,
    address: ADDRESS,
    city: CITY,
    latitude: VENUE_LATITUDE,
    longitude: VENUE_LONGITUDE,
    geocodingStatus: GeocodingStatus.ok,
    geocodingQueryHash: HASH,
    ...overrides,
  };
}

function build(geocodeResult: GeocodingResult = GEOCODE_OK) {
  const prisma = {
    establishment: {
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const geocoding = { geocode: jest.fn().mockResolvedValue(geocodeResult) };
  const logger = { raw: { info: jest.fn(), warn: jest.fn() } };
  const service = new EstablishmentLocationService(
    prisma as unknown as PrismaService,
    geocoding as unknown as GeocodingService,
    logger as unknown as AppLogger,
  );

  return { service, prisma, geocoding, logger };
}

describe('EstablishmentLocationService.sync', () => {
  it('reutiliza coordenadas vigentes sin volver a geocodificar', async () => {
    const { service, prisma, geocoding } = build();
    prisma.establishment.findUnique.mockResolvedValue(row());

    await expect(service.sync(ESTABLISHMENT_ID)).resolves.toEqual(GEOCODED_VIEW);
    expect(geocoding.geocode).not.toHaveBeenCalled();
    expect(prisma.establishment.updateMany).not.toHaveBeenCalled();
  });

  it('al cambiar la dirección limpia el punto viejo y geocodifica una vez', async () => {
    const { service, prisma, geocoding } = build();
    prisma.establishment.findUnique
      .mockResolvedValueOnce(row({ geocodingQueryHash: STALE_HASH }))
      .mockResolvedValueOnce(
        row({
          latitude: null,
          longitude: null,
          geocodingStatus: GeocodingStatus.pending,
          geocodingQueryHash: null,
        }),
      )
      .mockResolvedValueOnce(row({ latitude: GEOCODED_LATITUDE, longitude: GEOCODED_LONGITUDE }));

    await expect(service.sync(ESTABLISHMENT_ID)).resolves.toMatchObject({
      latitude: GEOCODED_LATITUDE,
      longitude: GEOCODED_LONGITUDE,
      geocodingStatus: GeocodingStatus.ok,
    });

    expect(prisma.establishment.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { id: ESTABLISHMENT_ID, address: ADDRESS, city: CITY },
        data: expect.objectContaining({
          latitude: null,
          longitude: null,
          geocodingStatus: GeocodingStatus.pending,
        }),
      }),
    );
    expect(geocoding.geocode).toHaveBeenCalledWith({
      address: ADDRESS,
      city: CITY,
    });
    expect(prisma.establishment.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { id: ESTABLISHMENT_ID, address: ADDRESS, city: CITY },
        data: expect.objectContaining({
          latitude: GEOCODED_LATITUDE,
          longitude: GEOCODED_LONGITUDE,
          geocodingStatus: GeocodingStatus.ok,
          geocodingQueryHash: HASH,
        }),
      }),
    );
  });

  it('guarda el fallo del proveedor como failed sin romper la edición', async () => {
    const { service, prisma, logger } = build(GEOCODE_FAILED);
    prisma.establishment.findUnique
      .mockResolvedValueOnce(row({ geocodingQueryHash: null }))
      .mockResolvedValueOnce(
        row({
          latitude: null,
          longitude: null,
          geocodingStatus: GeocodingStatus.pending,
          geocodingQueryHash: null,
        }),
      )
      .mockResolvedValueOnce(
        row({
          latitude: null,
          longitude: null,
          geocodingStatus: GeocodingStatus.failed,
          geocodingQueryHash: HASH,
        }),
      );

    await expect(service.sync(ESTABLISHMENT_ID)).resolves.toEqual({
      city: CITY,
      latitude: null,
      longitude: null,
      geocodingStatus: GeocodingStatus.failed,
    });

    expect(prisma.establishment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          latitude: null,
          longitude: null,
          geocodingStatus: GeocodingStatus.failed,
          geocodingQueryHash: HASH,
        }),
      }),
    );
    expect(logger.raw.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'establishment.geocoding_pending',
        establishmentId: ESTABLISHMENT_ID,
        reason: 'provider_error',
      }),
      'establishment.geocoding_pending',
    );
  });

  it('deja la sede en pending cuando no hay proveedor configurado', async () => {
    const { service, prisma } = build(GEOCODE_UNAVAILABLE);
    prisma.establishment.findUnique
      .mockResolvedValueOnce(
        row({ geocodingStatus: GeocodingStatus.pending, geocodingQueryHash: null }),
      )
      .mockResolvedValueOnce(
        row({
          latitude: null,
          longitude: null,
          geocodingStatus: GeocodingStatus.pending,
          geocodingQueryHash: null,
        }),
      )
      .mockResolvedValueOnce(
        row({
          latitude: null,
          longitude: null,
          geocodingStatus: GeocodingStatus.pending,
          geocodingQueryHash: HASH,
        }),
      );

    await expect(service.sync(ESTABLISHMENT_ID)).resolves.toMatchObject({
      latitude: null,
      longitude: null,
      geocodingStatus: GeocodingStatus.pending,
    });
  });

  it('limpia las coordenadas si se borra la dirección', async () => {
    const { service, prisma, geocoding } = build();
    prisma.establishment.findUnique
      .mockResolvedValueOnce(row({ address: null, city: null }))
      .mockResolvedValueOnce(
        row({
          address: null,
          city: null,
          latitude: null,
          longitude: null,
          geocodingStatus: GeocodingStatus.pending,
          geocodingQueryHash: null,
        }),
      );

    await expect(service.sync(ESTABLISHMENT_ID)).resolves.toMatchObject({
      latitude: null,
      longitude: null,
      geocodingStatus: GeocodingStatus.pending,
    });
    expect(prisma.establishment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ESTABLISHMENT_ID, address: null, city: null },
        data: expect.objectContaining({
          latitude: null,
          longitude: null,
          geocodingQueryHash: null,
        }),
      }),
    );
    expect(geocoding.geocode).not.toHaveBeenCalled();
  });

  it('no escribe ni geocodifica si una edición posterior ya cambió la dirección', async () => {
    const { service, prisma, geocoding } = build();
    prisma.establishment.findUnique
      .mockResolvedValueOnce(row({ geocodingQueryHash: STALE_HASH }))
      .mockResolvedValueOnce(
        row({
          address: OTHER_ADDRESS,
          city: OTHER_CITY,
          latitude: null,
          longitude: null,
          geocodingStatus: GeocodingStatus.pending,
          geocodingQueryHash: null,
        }),
      );
    prisma.establishment.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.sync(ESTABLISHMENT_ID)).resolves.toMatchObject({
      city: OTHER_CITY,
      latitude: null,
      longitude: null,
    });
    expect(prisma.establishment.updateMany).toHaveBeenCalledTimes(1);
    expect(geocoding.geocode).not.toHaveBeenCalled();
  });

  it('no pisa el resultado de una edición posterior que llega durante el geocode', async () => {
    const { service, prisma, logger } = build();
    prisma.establishment.findUnique
      .mockResolvedValueOnce(row({ geocodingQueryHash: STALE_HASH }))
      .mockResolvedValueOnce(
        row({
          latitude: null,
          longitude: null,
          geocodingStatus: GeocodingStatus.pending,
          geocodingQueryHash: null,
        }),
      )
      .mockResolvedValueOnce(
        row({
          address: OTHER_ADDRESS,
          city: OTHER_CITY,
          latitude: null,
          longitude: null,
          geocodingStatus: GeocodingStatus.pending,
          geocodingQueryHash: null,
        }),
      );
    prisma.establishment.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    await expect(service.sync(ESTABLISHMENT_ID)).resolves.toEqual({
      city: OTHER_CITY,
      latitude: null,
      longitude: null,
      geocodingStatus: GeocodingStatus.pending,
    });
    // The geocode of the old address is discarded instead of persisted.
    expect(prisma.establishment.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma.establishment.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ geocodingQueryHash: HASH }),
      }),
    );
    expect(logger.raw.info).not.toHaveBeenCalled();
  });

  it('responde 404 si la sede no existe', async () => {
    const { service, prisma } = build();
    prisma.establishment.findUnique.mockResolvedValue(null);

    await expect(service.sync(ESTABLISHMENT_ID)).rejects.toMatchObject({
      status: 404,
      code: 'ESTABLISHMENT_NOT_FOUND',
    });
  });
});

describe('EstablishmentLocationService.trySync', () => {
  it('no falla la respuesta cuando la lectura posterior al commit falla', async () => {
    const { service, prisma, logger } = build();
    prisma.establishment.findUnique.mockRejectedValue(new Error(LOOKUP_FAILURE_MESSAGE));

    await expect(service.trySync(ESTABLISHMENT_ID)).resolves.toBeNull();

    expect(logger.raw.warn).toHaveBeenCalledWith(
      {
        event: 'establishment.location_sync_failed',
        establishmentId: ESTABLISHMENT_ID,
        code: 'UNEXPECTED_ERROR',
      },
      'establishment.location_sync_failed',
    );
    // No address, city, coordinates or user data in the diagnostic.
    expect(JSON.stringify(logger.raw.warn.mock.calls)).not.toMatch(
      new RegExp(
        [TEST_ADDRESS, CITY, VENUE_LATITUDE, VENUE_LONGITUDE].join('|'),
      ),
    );
  });

  it('no falla la respuesta cuando el guardado de coordenadas falla', async () => {
    const { service, prisma, logger } = build();
    prisma.establishment.findUnique.mockResolvedValue(
      row({ geocodingStatus: GeocodingStatus.pending, geocodingQueryHash: HASH }),
    );
    prisma.establishment.updateMany.mockRejectedValue(new Error(WRITE_FAILURE_MESSAGE));

    await expect(service.trySync(ESTABLISHMENT_ID)).resolves.toBeNull();
    expect(logger.raw.warn).toHaveBeenCalledTimes(1);
    expect(logger.raw.warn.mock.calls[0][0]).toMatchObject({
      code: 'UNEXPECTED_ERROR',
      establishmentId: ESTABLISHMENT_ID,
    });
  });

  it('registra el código del error de negocio sin datos personales', async () => {
    const { service, prisma, logger } = build();
    prisma.establishment.findUnique.mockResolvedValue(null);

    await expect(service.trySync(ESTABLISHMENT_ID)).resolves.toBeNull();
    expect(logger.raw.warn.mock.calls[0][0]).toMatchObject({
      code: 'ESTABLISHMENT_NOT_FOUND',
    });
  });
});
