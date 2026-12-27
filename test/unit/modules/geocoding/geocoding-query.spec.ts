import {
  geocodingQueryHash,
  normalizeGeocodingText,
} from '@/modules/geocoding/geocoding-query';
import { ADDRESS, ADDRESS_123, ADDRESS_124, CITY, LOWER_ADDRESS, MESSY_ADDRESS, MESSY_FULL_ADDRESS, OTHER_CITY, THIRD_CITY } from './mocks/geocoding-fixtures';


describe('geocoding-query', () => {
  it('normaliza espacios y mayúsculas antes de consultar al proveedor', () => {
    expect(normalizeGeocodingText(MESSY_FULL_ADDRESS)).toBe(
      LOWER_ADDRESS,
    );
  });

  it('genera el mismo hash para una edición cosmética de la dirección', () => {
    expect(geocodingQueryHash(ADDRESS_123, CITY)).toBe(
      geocodingQueryHash(MESSY_ADDRESS, ' BOGOTÁ '),
    );
  });

  it('cambia el hash cuando cambia la dirección o la ciudad', () => {
    const base = geocodingQueryHash(ADDRESS_123, CITY);

    expect(geocodingQueryHash(ADDRESS_124, CITY)).not.toBe(base);
    expect(geocodingQueryHash(ADDRESS_123, OTHER_CITY)).not.toBe(base);
  });

  it('produce un SHA-256 hexadecimal de 64 caracteres', () => {
    expect(geocodingQueryHash(ADDRESS, THIRD_CITY)).toMatch(/^[a-f0-9]{64}$/);
  });
});
