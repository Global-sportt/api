import { GeocodingStatus } from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import type { GeocodingService } from '@/modules/geocoding/geocoding.service';
import type { GeocodingResult } from '@/modules/geocoding/geocoding.types';
import { geocodingQueryHash } from '@/modules/geocoding/geocoding-query';
import {
  EstablishmentLocationService,
} from '@/modules/establishments/establishment-location.service';
import { CITY, OTHER_ADDRESS, OTHER_CITY, TEST_ADDRESS } from './mocks/establishment-fixtures';


const ADDRESS = TEST_ADDRESS;
const HASH = geocodingQueryHash(ADDRESS, CITY);
const STALE_HASH = 'b'.repeat(64);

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
    id: 'e1',
    address: ADDRESS,
    city: CITY,
    latitude: 4.6533,
    longitude: -74.0836,
    geocodingStatus: GeocodingStatus.ok,
    geocodingQueryHash: HASH,
    ...overrides,
  };
}

function build(geocodeResult: GeocodingResult = {
  status: 'ok',
  latitude: 4.7,
  longitude: -74.1,
  city: CITY,
  reason: null,
}) {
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

    await expect(service.sync('e1')).resolves.toEqual({
      city: CITY,
      latitude: 4.6533,
      longitude: -74.0836,
      geocodingStatus: GeocodingStatus.ok,
    });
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
      .mockResolvedValueOnce(row({ latitude: 4.7, longitude: -74.1 }));

    await expect(service.sync('e1')).resolves.toMatchObject({
      latitude: 4.7,
      longitude: -74.1,
      geocodingStatus: GeocodingStatus.ok,
    });

    expect(prisma.establishment.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { id: 'e1', address: ADDRESS, city: CITY },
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
        where: { id: 'e1', address: ADDRESS, city: CITY },
        data: expect.objectContaining({
          latitude: 4.7,
          longitude: -74.1,
          geocodingStatus: GeocodingStatus.ok,
          geocodingQueryHash: HASH,
        }),
      }),
    );
  });

  it('guarda el fallo del proveedor como failed sin romper la edición', async () => {
    const { service, prisma, logger } = build({
      status: 'failed',
      latitude: null,
      longitude: null,
      city: null,
      reason: 'provider_error',
    });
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

    await expect(service.sync('e1')).resolves.toEqual({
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
        establishmentId: 'e1',
        reason: 'provider_error',
      }),
      'establishment.geocoding_pending',
    );
  });

  it('deja la sede en pending cuando no hay proveedor configurado', async () => {
    const { service, prisma } = build({
      status: 'unavailable',
      latitude: null,
      longitude: null,
      city: null,
      reason: 'not_configured',
    });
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

    await expect(service.sync('e1')).resolves.toMatchObject({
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

    await expect(service.sync('e1')).resolves.toMatchObject({
      latitude: null,
      longitude: null,
      geocodingStatus: GeocodingStatus.pending,
    });
    expect(prisma.establishment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'e1', address: null, city: null },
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

    await expect(service.sync('e1')).resolves.toMatchObject({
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

    await expect(service.sync('e1')).resolves.toEqual({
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

    await expect(service.sync('e1')).rejects.toMatchObject({
      status: 404,
      code: 'ESTABLISHMENT_NOT_FOUND',
    });
  });
});

describe('EstablishmentLocationService.trySync', () => {
  it('no falla la respuesta cuando la lectura posterior al commit falla', async () => {
    const { service, prisma, logger } = build();
    prisma.establishment.findUnique.mockRejectedValue(new Error('db down'));

    await expect(service.trySync('e1')).resolves.toBeNull();

    expect(logger.raw.warn).toHaveBeenCalledWith(
      {
        event: 'establishment.location_sync_failed',
        establishmentId: 'e1',
        code: 'UNEXPECTED_ERROR',
      },
      'establishment.location_sync_failed',
    );
    // No address, city, coordinates or user data in the diagnostic.
    expect(JSON.stringify(logger.raw.warn.mock.calls)).not.toMatch(
      /Calle 123|Bogotá|4\.6533|-74\.0836/,
    );
  });

  it('no falla la respuesta cuando el guardado de coordenadas falla', async () => {
    const { service, prisma, logger } = build();
    prisma.establishment.findUnique.mockResolvedValue(
      row({ geocodingStatus: GeocodingStatus.pending, geocodingQueryHash: HASH }),
    );
    prisma.establishment.updateMany.mockRejectedValue(new Error('write failed'));

    await expect(service.trySync('e1')).resolves.toBeNull();
    expect(logger.raw.warn).toHaveBeenCalledTimes(1);
    expect(logger.raw.warn.mock.calls[0][0]).toMatchObject({
      code: 'UNEXPECTED_ERROR',
      establishmentId: 'e1',
    });
  });

  it('registra el código del error de negocio sin datos personales', async () => {
    const { service, prisma, logger } = build();
    prisma.establishment.findUnique.mockResolvedValue(null);

    await expect(service.trySync('e1')).resolves.toBeNull();
    expect(logger.raw.warn.mock.calls[0][0]).toMatchObject({
      code: 'ESTABLISHMENT_NOT_FOUND',
    });
  });
});
