import { GeocodingStatus } from '@prisma/client';
import {
  withLocation,
} from '@/modules/establishments/establishment-location-response';
import {
  ADDRESS,
  CITY,
  CLIENT_LATITUDE,
  CLIENT_LONGITUDE,
  ESTABLISHMENT_ID,
  VENUE_LATITUDE,
  VENUE_LONGITUDE,
  VENUE_NAME,
} from './mocks/establishment-fixtures';


describe('withLocation', () => {
  it('devuelve la edición confirmada con la ubicación resuelta', () => {
    expect(
      withLocation(
        {
          id: ESTABLISHMENT_ID,
          name: VENUE_NAME,
          geocodingStatus: GeocodingStatus.pending,
        },
        {
          city: CITY,
          latitude: CLIENT_LATITUDE,
          longitude: CLIENT_LONGITUDE,
          geocodingStatus: GeocodingStatus.ok,
        },
      ),
    ).toEqual({
      id: ESTABLISHMENT_ID,
      name: VENUE_NAME,
      city: CITY,
      latitude: CLIENT_LATITUDE,
      longitude: CLIENT_LONGITUDE,
      geocodingStatus: GeocodingStatus.ok,
    });
  });

  it('si el enriquecimiento falla conserva la edición sin coordenadas obsoletas', () => {
    expect(
      withLocation(
        {
          id: ESTABLISHMENT_ID,
          name: VENUE_NAME,
          address: ADDRESS,
          latitude: VENUE_LATITUDE,
          longitude: VENUE_LONGITUDE,
          geocodingStatus: GeocodingStatus.ok,
        },
        null,
      ),
    ).toEqual({
      id: ESTABLISHMENT_ID,
      name: VENUE_NAME,
      address: ADDRESS,
      latitude: null,
      longitude: null,
      geocodingStatus: GeocodingStatus.pending,
    });
  });

  it('no inventa un estado distinto del ya registrado', () => {
    expect(
      withLocation(
        { id: ESTABLISHMENT_ID, geocodingStatus: GeocodingStatus.failed },
        null,
      ),
    ).toEqual({
      id: ESTABLISHMENT_ID,
      latitude: null,
      longitude: null,
      geocodingStatus: GeocodingStatus.failed,
    });
  });
});
