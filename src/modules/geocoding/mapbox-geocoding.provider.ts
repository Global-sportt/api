import type {
  GeocodingProvider,
  GeocodingQuery,
  ProviderGeocodeOutcome,
} from './geocoding.types';

export const MAPBOX_FORWARD_URL =
  'https://api.mapbox.com/search/geocode/v6/forward';

/**
 * A venue needs a street-level point: `address` (a numbered address) or
 * `street`. `place`, `locality`, `district`, `postcode`, `region` and
 * `country` describe an area, so their coordinates are the area centroid, not
 * the venue (ADR-001: no invented fallback points).
 */
const ALLOWED_FEATURE_TYPES = new Set(['address', 'street']);
const ALLOWED_CONFIDENCE = new Set(['exact', 'high', 'medium']);
const ALLOWED_ACCURACY = new Set([
  'rooftop',
  'parcel',
  'point',
  'interpolated',
  'intersection',
]);

export interface MapboxGeocodingOptions {
  apiKey: string;
  timeoutMs: number;
  country: string;
  language?: string;
  /** Injectable only for tests: production always uses the global fetch. */
  fetchImpl?: typeof fetch;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function contextCity(context: unknown): string | null {
  const record = asRecord(context);
  if (!record) return null;

  for (const key of ['place', 'locality', 'district'] as const) {
    const name = asRecord(record[key])?.name;
    if (typeof name === 'string' && name.trim()) return name.trim();
  }

  return null;
}

/**
 * Maps a Mapbox Geocoding v6 forward response to the provider contract.
 * Results below address level or with weak confidence are discarded instead
 * of stored as a fake precise point.
 */
export function parseMapboxForwardResponse(
  body: unknown,
): ProviderGeocodeOutcome {
  const features = asRecord(body)?.features;
  if (!Array.isArray(features)) {
    return { ok: false, reason: 'provider_error' };
  }

  let sawCandidate = false;

  for (const raw of features) {
    const properties = asRecord(asRecord(raw)?.properties);
    if (!properties) continue;
    sawCandidate = true;

    const featureType = properties.feature_type;
    if (
      typeof featureType === 'string' &&
      !ALLOWED_FEATURE_TYPES.has(featureType)
    ) {
      continue;
    }

    const confidence = asRecord(properties.match_code)?.confidence;
    if (typeof confidence === 'string' && !ALLOWED_CONFIDENCE.has(confidence)) {
      continue;
    }

    const coordinates = asRecord(properties.coordinates);
    const latitude = asFiniteNumber(coordinates?.latitude);
    const longitude = asFiniteNumber(coordinates?.longitude);
    if (
      latitude === null ||
      longitude === null ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      continue;
    }

    sawCandidate = true;

    const accuracy = coordinates?.accuracy;
    if (typeof accuracy === 'string' && !ALLOWED_ACCURACY.has(accuracy)) {
      continue;
    }

    return {
      ok: true,
      result: {
        latitude,
        longitude,
        city: contextCity(properties.context),
      },
    };
  }

  return sawCandidate
    ? { ok: false, reason: 'low_confidence' }
    : { ok: false, reason: 'no_result' };
}

export function buildMapboxForwardUrl(
  query: GeocodingQuery,
  options: Pick<MapboxGeocodingOptions, 'apiKey' | 'country' | 'language'>,
): string {
  const url = new URL(MAPBOX_FORWARD_URL);
  url.searchParams.set('q', `${query.address}, ${query.city}`);
  url.searchParams.set('country', options.country);
  url.searchParams.set('language', options.language ?? 'es');
  url.searchParams.set('permanent', 'true');
  url.searchParams.set('types', 'address,street');
  url.searchParams.set('access_token', options.apiKey);
  return url.toString();
}

/**
 * Mapbox Geocoding API v6 in `permanent=true` mode (ADR-001): the result may be
 * stored indefinitely, unlike temporary geocoding.
 */
export class MapboxGeocodingProvider implements GeocodingProvider {
  readonly name = 'mapbox';

  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: MapboxGeocodingOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async geocode(query: GeocodingQuery): Promise<ProviderGeocodeOutcome> {
    let response: Response;

    try {
      response = await this.fetchImpl(
        buildMapboxForwardUrl(query, this.options),
        { signal: AbortSignal.timeout(this.options.timeoutMs) },
      );
    } catch (error) {
      return {
        ok: false,
        reason: isTimeoutError(error) ? 'timeout' : 'provider_error',
      };
    }

    if (!response.ok) {
      return { ok: false, reason: 'provider_error' };
    }

    try {
      return parseMapboxForwardResponse(await response.json());
    } catch {
      return { ok: false, reason: 'provider_error' };
    }
  }
}

function isTimeoutError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === 'TimeoutError' || name === 'AbortError';
}
