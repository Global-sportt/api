/** Address components sent to the geocoder. Never includes user data. */
export interface GeocodingQuery {
  address: string;
  city: string;
}

export type ProviderFailureReason =
  | 'no_result'
  | 'low_confidence'
  | 'provider_error'
  | 'timeout';

export interface ProviderGeocodeSuccess {
  latitude: number;
  longitude: number;
  city: string | null;
}

export type ProviderGeocodeOutcome =
  | { ok: true; result: ProviderGeocodeSuccess }
  | { ok: false; reason: ProviderFailureReason };

/** One provider implementation. Tests inject a fake fetch, never the network. */
export interface GeocodingProvider {
  readonly name: string;
  geocode(query: GeocodingQuery): Promise<ProviderGeocodeOutcome>;
}

export type GeocodingOutcomeStatus = 'ok' | 'failed' | 'unavailable';

/**
 * Result consumed by the location service. It never throws: a provider
 * failure is data, because the address must be saved regardless.
 */
export interface GeocodingResult {
  status: GeocodingOutcomeStatus;
  latitude: number | null;
  longitude: number | null;
  city: string | null;
  reason: ProviderFailureReason | 'not_configured' | null;
}
