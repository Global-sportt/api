import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ESTABLISHMENT_SPORT_SLUGS,
  normalizeEstablishmentSport,
  presentationImageForSport,
} from '@/modules/establishments/sport-catalog';
import { REPO_ROOT } from '../../repo-root';
import { SOCCER_SLUG } from './mocks/establishment-fixtures';


describe('sport-catalog', () => {
  it('normaliza slugs y devuelve imagen de presentación', () => {
    expect(normalizeEstablishmentSport(' Fútbol ')).toBe(SOCCER_SLUG);
    expect(presentationImageForSport(SOCCER_SLUG)).toMatch(/futbol/);
  });

  it('rechaza deportes desconocidos', () => {
    expect(normalizeEstablishmentSport('cricket')).toBeNull();
  });

  it('incluye un archivo de portada real para cada deporte', () => {
    for (const sport of ESTABLISHMENT_SPORT_SLUGS) {
      const url = presentationImageForSport(sport);
      expect(url).toBe(`/static/space-covers/${sport}.jpg`);
      const file = join(
        REPO_ROOT,
        'src',
        'assets',
        'space-covers',
        `${sport}.jpg`,
      );
      if (!existsSync(file)) throw new Error(`falta ${file}`);
      const bytes = readFileSync(file);
      expect(bytes[0]).toBe(0xff);
      expect(bytes[1]).toBe(0xd8);
      expect(bytes[2]).toBe(0xff);
      expect(bytes.length).toBeGreaterThan(5_000);
    }
  });
});