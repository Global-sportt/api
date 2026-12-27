import {
  geocodingQueryHash,
  normalizeGeocodingText,
} from '@/modules/geocoding/geocoding-query';

describe('geocoding-query', () => {
  it('normaliza espacios y mayúsculas antes de consultar al proveedor', () => {
    expect(normalizeGeocodingText('  Calle   123  #45-67 ')).toBe(
      'calle 123 #45-67',
    );
  });

  it('genera el mismo hash para una edición cosmética de la dirección', () => {
    expect(geocodingQueryHash('Calle 123', 'Bogotá')).toBe(
      geocodingQueryHash('  calle   123 ', ' BOGOTÁ '),
    );
  });

  it('cambia el hash cuando cambia la dirección o la ciudad', () => {
    const base = geocodingQueryHash('Calle 123', 'Bogotá');

    expect(geocodingQueryHash('Calle 124', 'Bogotá')).not.toBe(base);
    expect(geocodingQueryHash('Calle 123', 'Medellín')).not.toBe(base);
  });

  it('produce un SHA-256 hexadecimal de 64 caracteres', () => {
    expect(geocodingQueryHash('Calle 1', 'Cali')).toMatch(/^[a-f0-9]{64}$/);
  });
});
