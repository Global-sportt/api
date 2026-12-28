import { selectVenueCandidates } from '@/modules/venue-recommendations/venue-recommendation-scope';
import { venueIds } from '../establishments/mocks/venue-summary-fixtures';
import {
  CITY_WITHOUT_VENUES,
  FALLBACK_CITY_SCOPE_VENUE_IDS,
  FALLBACK_CITY_SCOPE_VENUES,
  HOME_CITY,
  HOME_CITY_UPPERCASE,
  NO_RESIDENCE_SCOPE_VENUE_IDS,
  NO_RESIDENCE_SCOPE_VENUES,
  RADIUS_REQUESTED_KM,
  RADIUS_SCOPE_VENUE_IDS,
  RADIUS_SCOPE_VENUES,
  RESIDENCE_CITY_SCOPE_ALL_IDS,
  RESIDENCE_CITY_SCOPE_VENUE_IDS,
  RESIDENCE_CITY_SCOPE_VENUES,
  SCOPE_ALL,
  SCOPE_CITY,
  SCOPE_NEARBY,
} from './mocks/venue-recommendation-fixtures';

describe('selectVenueCandidates', () => {
  it('con ubicación deja solo las sedes dentro del radio', () => {
    const selection = selectVenueCandidates(RADIUS_SCOPE_VENUES, {
      hasPoint: true,
      residenceCity: HOME_CITY,
      radiusKm: RADIUS_REQUESTED_KM,
    });

    expect(selection.scope).toBe(SCOPE_NEARBY);
    expect(venueIds(selection.items)).toEqual(RADIUS_SCOPE_VENUE_IDS);
  });

  it('sin ninguna sede cerca cae a la ciudad de registro', () => {
    const selection = selectVenueCandidates(FALLBACK_CITY_SCOPE_VENUES, {
      hasPoint: true,
      residenceCity: HOME_CITY_UPPERCASE,
      radiusKm: RADIUS_REQUESTED_KM,
    });

    expect(selection.scope).toBe(SCOPE_CITY);
    expect(venueIds(selection.items)).toEqual(FALLBACK_CITY_SCOPE_VENUE_IDS);
  });

  it('sin ubicación acota a la ciudad de registro comparando por slug', () => {
    const selection = selectVenueCandidates(RESIDENCE_CITY_SCOPE_VENUES, {
      hasPoint: false,
      residenceCity: HOME_CITY_UPPERCASE,
      radiusKm: RADIUS_REQUESTED_KM,
    });

    expect(selection.scope).toBe(SCOPE_CITY);
    expect(venueIds(selection.items)).toEqual(RESIDENCE_CITY_SCOPE_VENUE_IDS);
  });

  it('sin ciudad registrada devuelve todas las sedes activas', () => {
    const selection = selectVenueCandidates(NO_RESIDENCE_SCOPE_VENUES, {
      hasPoint: false,
      residenceCity: null,
      radiusKm: RADIUS_REQUESTED_KM,
    });

    expect(selection.scope).toBe(SCOPE_ALL);
    expect(venueIds(selection.items)).toEqual(NO_RESIDENCE_SCOPE_VENUE_IDS);
  });

  it('si la ciudad registrada no tiene sedes devuelve todas', () => {
    const selection = selectVenueCandidates(RESIDENCE_CITY_SCOPE_VENUES, {
      hasPoint: false,
      residenceCity: CITY_WITHOUT_VENUES,
      radiusKm: RADIUS_REQUESTED_KM,
    });

    expect(selection.scope).toBe(SCOPE_ALL);
    expect(venueIds(selection.items)).toEqual(RESIDENCE_CITY_SCOPE_ALL_IDS);
  });

  it('sin sedes activas devuelve un conjunto vacío', () => {
    const selection = selectVenueCandidates([], {
      hasPoint: true,
      residenceCity: HOME_CITY,
      radiusKm: RADIUS_REQUESTED_KM,
    });

    expect(selection).toEqual({ scope: SCOPE_ALL, items: [] });
  });
});
