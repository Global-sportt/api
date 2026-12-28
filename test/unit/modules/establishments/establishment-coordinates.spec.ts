import { GeocodingStatus } from '@prisma/client';
import {
  decimalToNumber,
  freshCoordinates,
  type CoordinateSourceRow,
} from '@/modules/establishments/establishment-coordinates';
import { geocodingQueryHash } from '@/modules/geocoding/geocoding-query';
import {
  CITY,
  DECIMAL_SAMPLE,
  DECIMAL_SAMPLE_TEXT,
  NON_NUMERIC_COORDINATE,
  STALE_HASH_ALPHA,
  TEST_ADDRESS,
  VENUE_LATITUDE,
  VENUE_LONGITUDE,
} from './mocks/establishment-fixtures';


const address = TEST_ADDRESS;
const city = CITY;
const hash = geocodingQueryHash(address, city);

function row(overrides: Partial<CoordinateSourceRow> = {}): CoordinateSourceRow {
  return {
    address,
    city,
    latitude: VENUE_LATITUDE,
    longitude: VENUE_LONGITUDE,
    geocodingStatus: GeocodingStatus.ok,
    geocodingQueryHash: hash,
    ...overrides,
  };
}

describe('decimalToNumber', () => {
  it('acepta número, cadena y Decimal de Prisma', () => {
    expect(decimalToNumber(DECIMAL_SAMPLE)).toBe(DECIMAL_SAMPLE);
    expect(decimalToNumber(DECIMAL_SAMPLE_TEXT)).toBe(DECIMAL_SAMPLE);
    expect(decimalToNumber({ toNumber: () => DECIMAL_SAMPLE })).toBe(
      DECIMAL_SAMPLE,
    );
  });

  it('devuelve null para valores ausentes o no finitos', () => {
    expect(decimalToNumber(null)).toBeNull();
    expect(decimalToNumber(undefined)).toBeNull();
    expect(decimalToNumber(NON_NUMERIC_COORDINATE)).toBeNull();
    expect(decimalToNumber(Number.NaN)).toBeNull();
  });
});

describe('freshCoordinates', () => {
  it('publica coordenadas vigentes para la dirección actual', () => {
    expect(freshCoordinates(row())).toEqual({
      latitude: VENUE_LATITUDE,
      longitude: VENUE_LONGITUDE,
    });
  });

  it('oculta coordenadas de una dirección anterior', () => {
    expect(
      freshCoordinates(row({ geocodingQueryHash: STALE_HASH_ALPHA })),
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
