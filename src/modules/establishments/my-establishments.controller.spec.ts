import { MyEstablishmentsController } from './establishments.controller';
import type { EstablishmentLocationService } from './establishment-location.service';
import type { EstablishmentsService } from './establishments.service';

describe('MyEstablishmentsController', () => {
  it('delega crear sede propia con ownerUserId del actor y completa la ubicación', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'e1' });
    const sync = jest.fn().mockResolvedValue({
      city: 'Bogotá',
      latitude: 4.65,
      longitude: -74.05,
      geocodingStatus: 'ok',
    });
    const controller = new MyEstablishmentsController(
      {
        create,
        listMine: jest.fn(),
      } as unknown as EstablishmentsService,
      { sync } as unknown as EstablishmentLocationService,
    );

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
      geocodingStatus: 'ok',
    });

    expect(create).toHaveBeenCalledWith('user-1', {
      ...dto,
      ownerUserId: 'user-1',
    }, 'request-1');
    expect(sync).toHaveBeenCalledWith('e1');
  });
});