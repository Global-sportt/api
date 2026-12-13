import { GeocodingStatus } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { MyEstablishmentsController } from './establishments.controller';
import type { EstablishmentLocationService } from './establishment-location.service';
import type { EstablishmentsService } from './establishments.service';

const dto = {
  name: 'Sede',
  slug: 'sede',
  address: 'Calle 1',
  city: 'Bogotá',
  contactEmail: 'sede@example.com',
  contactPhone: '+57 300',
  sport: 'futbol' as const,
  transferKey: 'llave-demo',
};

describe('MyEstablishmentsController', () => {
  it('delega crear sede propia con ownerUserId del actor y completa la ubicación', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'e1' });
    const trySync = jest.fn().mockResolvedValue({
      city: 'Bogotá',
      latitude: 4.65,
      longitude: -74.05,
      geocodingStatus: GeocodingStatus.ok,
    });
    const controller = new MyEstablishmentsController(
      {
        create,
        listMine: jest.fn(),
      } as unknown as EstablishmentsService,
      { trySync } as unknown as EstablishmentLocationService,
    );

    await expect(
      controller.createMine(
        { userId: 'user-1', sessionId: 's-1', client: 'web' },
        dto,
        'request-1',
      ),
    ).resolves.toEqual({
      id: 'e1',
      city: 'Bogotá',
      latitude: 4.65,
      longitude: -74.05,
      geocodingStatus: GeocodingStatus.ok,
    });

    expect(create).toHaveBeenCalledWith('user-1', {
      ...dto,
      ownerUserId: 'user-1',
    }, 'request-1');
    expect(trySync).toHaveBeenCalledWith('e1');
  });

  it('responde el alta guardada cuando el enriquecimiento de ubicación falla', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'e1', slug: 'sede' });
    const trySync = jest.fn().mockResolvedValue(null);
    const controller = new MyEstablishmentsController(
      {
        create,
        listMine: jest.fn(),
      } as unknown as EstablishmentsService,
      { trySync } as unknown as EstablishmentLocationService,
    );

    await expect(
      controller.createMine(
        { userId: 'user-1', sessionId: 's-1', client: 'web' },
        dto,
      ),
    ).resolves.toEqual({
      id: 'e1',
      slug: 'sede',
      latitude: null,
      longitude: null,
      geocodingStatus: GeocodingStatus.pending,
    });
  });

  it('propaga un alta fallida sin enmascararla como fallo de ubicación', async () => {
    const failure = new AppError(
      409,
      'SLUG_TAKEN',
      'El slug ya está ocupado.',
    );
    const create = jest.fn().mockRejectedValue(failure);
    const trySync = jest.fn();
    const controller = new MyEstablishmentsController(
      {
        create,
        listMine: jest.fn(),
      } as unknown as EstablishmentsService,
      { trySync } as unknown as EstablishmentLocationService,
    );

    await expect(
      controller.createMine(
        { userId: 'user-1', sessionId: 's-1', client: 'web' },
        dto,
      ),
    ).rejects.toBe(failure);
    expect(trySync).not.toHaveBeenCalled();
  });
});
