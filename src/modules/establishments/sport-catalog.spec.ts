import {
  normalizeEstablishmentSport,
  presentationImageForSport,
} from './sport-catalog';

describe('sport-catalog', () => {
  it('normaliza slugs y devuelve imagen de presentación', () => {
    expect(normalizeEstablishmentSport(' Fútbol ')).toBe('futbol');
    expect(presentationImageForSport('futbol')).toMatch(/futbol/);
  });

  it('rechaza deportes desconocidos', () => {
    expect(normalizeEstablishmentSport('cricket')).toBeNull();
  });
});