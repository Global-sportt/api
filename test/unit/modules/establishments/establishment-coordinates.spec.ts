import { GeocodingStatus } from '@prisma/client';
import {
  decimalToNumber,
  freshCoordinates,
  type CoordinateSourceRow,
} from '@/modules/establishments/establishment-coordinates';
import { geocodingQueryHash } from '@/modules/geocoding/geocoding-query';
import { CITY, TEST_ADDRESS } from './mocks/establishment-fixtures';


const address = TEST_ADDRESS;
const city = CITY;
const hash = geocodingQueryHash(address, city);

function row(overrides: Partial<CoordinateSourceRow> = {}): CoordinateSourceRow {
  return {
    address,
    city,
    latitude: 4.6533,
    longitude: -74.0836,
    geocodingStatus: GeocodingStatus.ok,
    geocodingQueryHash: hash,
    ...overrides,
  };
}

describe('decimalToNumber', () => {
  it('acepta número, cadena y Decimal de Prisma', () => {
    expect(decimalToNumber(4.5)).toBe(4.5);
    expect(decimalToNumber('4.5')).toBe(4.5);
    expect(decimalToNumber({ toNumber: () => 4.5 })).toBe(4.5);
  });

  it('devuelve null para valores ausentes o no finitos', () => {
    expect(decimalToNumber(null)).toBeNull();
    expect(decimalToNumber(undefined)).toBeNull();
    expect(decimalToNumber('sin número')).toBeNull();
    expect(decimalToNumber(Number.NaN)).toBeNull();
  });
});

describe('freshCoordinates', () => {
  it('publica coordenadas vigentes para la dirección actual', () => {
    expect(freshCoordinates(row())).toEqual({
      latitude: 4.6533,
      longitude: -74.0836,
    });
  });

  it('oculta coordenadas de una dirección anterior', () => {
    expect(
      freshCoordinates(row({ geocodingQueryHash: 'a'.repeat(64) })),
    ).toBeNull();
  });

  it('oculta coordenadas si el estado no es ok', () => {
    expect(
      freshCoordinates(row({ geocodingStatus: GeocodingStatus.failed })),
    ).toBeNull();
    expect(
      freshCoordinates(row({ geocodingStatus: GeocodingStatus.pending })),
    ).toBeNull();
  });

  it('oculta coordenadas sin dirección o ciudad', () => {
    expect(freshCoordinates(row({ address: null }))).toBeNull();
    expect(freshCoordinates(row({ city: null }))).toBeNull();
  });

  it('oculta un par de coordenadas incompleto', () => {
    expect(freshCoordinates(row({ longitude: null }))).toBeNull();
  });
});
