import { GeocodingStatus } from '@prisma/client';
import {
  withLocation,
} from '@/modules/establishments/establishment-location-response';

describe('withLocation', () => {
  it('devuelve la edición confirmada con la ubicación resuelta', () => {
    expect(
      withLocation(
        { id: 'e1', name: 'Sede', geocodingStatus: GeocodingStatus.pending },
        {
          city: 'Bogotá',
          latitude: 4.65,
          longitude: -74.05,
          geocodingStatus: GeocodingStatus.ok,
        },
      ),
    ).toEqual({
      id: 'e1',
      name: 'Sede',
      city: 'Bogotá',
      latitude: 4.65,
      longitude: -74.05,
      geocodingStatus: GeocodingStatus.ok,
    });
  });

  it('si el enriquecimiento falla conserva la edición sin coordenadas obsoletas', () => {
    expect(
      withLocation(
        {
          id: 'e1',
          name: 'Sede',
          address: 'Calle 1',
          latitude: 4.6533,
          longitude: -74.0836,
          geocodingStatus: GeocodingStatus.ok,
        },
        null,
      ),
    ).toEqual({
      id: 'e1',
      name: 'Sede',
      address: 'Calle 1',
      latitude: null,
      longitude: null,
      geocodingStatus: GeocodingStatus.pending,
    });
  });

  it('no inventa un estado distinto del ya registrado', () => {
    expect(
      withLocation(
        { id: 'e1', geocodingStatus: GeocodingStatus.failed },
        null,
      ),
    ).toEqual({
      id: 'e1',
      latitude: null,
      longitude: null,
      geocodingStatus: GeocodingStatus.failed,
    });
  });
});
