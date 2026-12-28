import type { PublicVenueSummary } from '@/modules/establishments/establishments-catalog.service';
import { matchesCity } from '@/modules/establishments/public-venue-catalog';
import type { VenueFeedScope } from './venue-recommendations.types';

/** Datos con los que se decide qué sedes entran al feed. */
export interface VenueScopeOptions {
  /**
   * El cliente envió `latitude` y `longitude`: cada sede trae su `distanceKm`
   * sin redondear, para que el borde del radio no dependa del redondeo.
   */
  hasPoint: boolean;
  /** Ciudad de registro del perfil; `null` si la cuenta no la tiene. */
  residenceCity: string | null;
  /** Radio en km que define «cerca» cuando hay punto. */
  radiusKm: number;
}

export interface VenueSelection {
  scope: VenueFeedScope;
  items: PublicVenueSummary[];
}

/**
 * Sedes candidatas del feed.
 *
 * Con ubicación entran solo las que están dentro del radio; si no hay ninguna
 * tan cerca se cae a la ciudad de registro para no devolver una pantalla vacía
 * habiendo sedes en la ciudad. Sin ubicación entran todas las de la ciudad de
 * registro; si el perfil no la tiene (o no hay sedes allí) entran todas las
 * activas. El orden final lo decide `sortRecommendedVenues`: aquí solo se
 * acota el conjunto.
 */
export function selectVenueCandidates(
  venues: readonly PublicVenueSummary[],
  options: VenueScopeOptions,
): VenueSelection {
  const nearby = options.hasPoint
    ? venues.filter((venue) => withinRadius(venue, options.radiusKm))
    : [];
  if (nearby.length > 0) return { scope: 'nearby', items: [...nearby] };

  const residenceCity = options.residenceCity;
  if (residenceCity) {
    const inCity = venues.filter((venue) =>
      matchesCity(venue.city, residenceCity),
    );
    if (inCity.length > 0) return { scope: 'city', items: inCity };
  }

  return { scope: 'all', items: [...venues] };
}

/**
 * Una sede sin coordenadas vigentes queda fuera de «cerca de mí». La distancia
 * de la candidata viene sin redondear: compararla redondeada colaría en el
 * radio sedes que están a 25,04 km cuando se pide un radio de 25 km.
 */
function withinRadius(venue: PublicVenueSummary, radiusKm: number): boolean {
  return venue.distanceKm !== null && venue.distanceKm <= radiusKm;
}
