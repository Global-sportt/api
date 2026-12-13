import { GeocodingStatus } from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import type { GeocodingService } from '@/modules/geocoding/geocoding.service';
import type { GeocodingResult } from '@/modules/geocoding/geocoding.types';
import { geocodingQueryHash } from '@/modules/geocoding/geocoding-query';
import { EstablishmentLocationService } from './establishment-location.service';

const ADDRESS = 'Calle 123 #45-67';
const CITY = 'Bogotá';
const HASH = geocodingQueryHash(ADDRESS, CITY);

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
      update: jest.fn(),
    },
  };
  const geocoding = { geocode: jest.fn().mockResolvedValue(geocodeResult) };
  const logger = { raw: { info: jest.fn(), warn: jest.fn() } };
  const service = new EstablishmentLocationService(
    prisma as unknown as PrismaService,
    geocoding as unknown as GeocodingService,
    logger as unknown as AppLogger,
  );

  return { service, prisma, geocoding };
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
    expect(prisma.establishment.update).not.toHaveBeenCalled();
  });

  it('al cambiar la dirección limpia el punto viejo y geocodifica una vez', async () => {
    const { service, prisma, geocoding } = build();
    prisma.establishment.findUnique.mockResolvedValue(
      row({ geocodingQueryHash: 'b'.repeat(64) }),
    );
    prisma.establishment.update
      .mockResolvedValueOnce(row({ latitude: null, longitude: null }))
      .mockResolvedValueOnce(row({ latitude: 4.7, longitude: -74.1 }));

    await expect(service.sync('e1')).resolves.toMatchObject({
      latitude: 4.7,
      longitude: -74.1,
      geocodingStatus: GeocodingStatus.ok,
    });

    expect(prisma.establishment.update).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { id: 'e1' },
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
    expect(prisma.establishment.update).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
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
    const { service, prisma } = build({
      status: 'failed',
      latitude: null,
      longitude: null,
      city: null,
      reason: 'provider_error',
    });
    prisma.establishment.findUnique.mockResolvedValue(
      row({ geocodingQueryHash: null }),
    );
    prisma.establishment.update
      .mockResolvedValueOnce(row({ latitude: null, longitude: null }))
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
  });

  it('deja la sede en pending cuando no hay proveedor configurado', async () => {
    const { service, prisma } = build({
      status: 'unavailable',
      latitude: null,
      longitude: null,
      city: null,
      reason: 'not_configured',
    });
    prisma.establishment.findUnique.mockResolvedValue(
      row({ geocodingStatus: GeocodingStatus.pending, geocodingQueryHash: null }),
    );
    prisma.establishment.update
      .mockResolvedValueOnce(row({ latitude: null, longitude: null }))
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
    prisma.establishment.findUnique.mockResolvedValue(
      row({ address: null }),
    );
    prisma.establishment.update.mockResolvedValue(
      row({
        address: null,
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
    expect(prisma.establishment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          latitude: null,
          longitude: null,
          geocodingQueryHash: null,
        }),
      }),
    );
    expect(geocoding.geocode).not.toHaveBeenCalled();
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
