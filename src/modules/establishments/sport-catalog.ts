/** Deportes admitidos al registrar una sede (slug en minúsculas). */
export const ESTABLISHMENT_SPORT_SLUGS = [
  'futbol',
  'futsal',
  'microfutbol',
  'padel',
  'baloncesto',
  'voleibol',
  'tenis',
  'natacion',
] as const;

export type EstablishmentSportSlug = (typeof ESTABLISHMENT_SPORT_SLUGS)[number];

/**
 * Rutas públicas de imagen de portada por deporte. El front puede servirlas
 * desde el mismo origen o reemplazarlas por URLs de CDN sin cambiar el slug.
 */
const SPORT_PRESENTATION_IMAGES: Record<EstablishmentSportSlug, string> = {
  futbol: '/static/space-covers/futbol.jpg',
  futsal: '/static/space-covers/futsal.jpg',
  microfutbol: '/static/space-covers/microfutbol.jpg',
  padel: '/static/space-covers/padel.jpg',
  baloncesto: '/static/space-covers/baloncesto.jpg',
  voleibol: '/static/space-covers/voleibol.jpg',
  tenis: '/static/space-covers/tenis.jpg',
  natacion: '/static/space-covers/natacion.jpg',
};

export const DEFAULT_SPACE_NAME = 'Cancha principal';
export const DEFAULT_SPACE_SLUG = 'principal';

export function presentationImageForSport(
  sport: EstablishmentSportSlug,
): string {
  return SPORT_PRESENTATION_IMAGES[sport];
}

export function normalizeEstablishmentSport(
  raw: string,
): EstablishmentSportSlug | null {
  const normalized = raw
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '');

  if (
    (ESTABLISHMENT_SPORT_SLUGS as readonly string[]).includes(normalized)
  ) {
    return normalized as EstablishmentSportSlug;
  }

  return null;
}