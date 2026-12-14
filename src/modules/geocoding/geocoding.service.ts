import { Injectable } from '@nestjs/common';
import { AppConfigService } from '@/config/app-config.service';
import type { Env } from '@/config/env';
import { AppLogger } from '@/common/logging/app-logger.service';
import {
  MapboxGeocodingProvider,
  type MapboxGeocodingOptions,
} from './mapbox-geocoding.provider';
import type {
  GeocodingProvider,
  GeocodingQuery,
  GeocodingResult,
  ProviderFailureReason,
} from './geocoding.types';

/** Upper bound of the query sent to the provider; the column allows 300. */
const MAX_QUERY_LENGTH = 500;

function unavailable(): GeocodingResult {
  return {
    status: 'unavailable',
    latitude: null,
    longitude: null,
    city: null,
    reason: 'not_configured',
  };
}

function failed(reason: ProviderFailureReason): GeocodingResult {
  return {
    status: 'failed',
    latitude: null,
    longitude: null,
    city: null,
    reason,
  };
}

/**
 * Thin orchestrator over the configured provider.
 *
 * Contract: `geocode` never throws. A missing key, a timeout, a provider error
 * or a weak match all become an explicit result, because the establishment
 * write must succeed even when the geocoder does not.
 */
@Injectable()
export class GeocodingService {
  private readonly provider: GeocodingProvider | null;

  constructor(config: AppConfigService, private readonly logger: AppLogger) {
    this.provider = createProvider(config.env);
  }

  get enabled(): boolean {
    return this.provider !== null;
  }

  get providerName(): string | null {
    return this.provider?.name ?? null;
  }

  async geocode(query: GeocodingQuery): Promise<GeocodingResult> {
    if (!this.provider) {
      return unavailable();
    }

    const address = query.address.trim();
    const city = query.city.trim();
    if (!address || !city || address.length + city.length > MAX_QUERY_LENGTH) {
      return failed('no_result');
    }

    let outcome;
    try {
      outcome = await this.provider.geocode({ address, city });
    } catch {
      // The provider implementations do not throw, but a future one might.
      outcome = { ok: false as const, reason: 'provider_error' as const };
    }

    if (outcome.ok) {
      return {
        status: 'ok',
        latitude: outcome.result.latitude,
        longitude: outcome.result.longitude,
        city: outcome.result.city,
        reason: null,
      };
    }

    // Only the provider and the failure reason are logged: never the address,
    // the city or the token.
    this.logger.raw.warn(
      {
        event: 'geocoding.failed',
        provider: this.provider.name,
        reason: outcome.reason,
      },
      'geocoding failed',
    );

    return failed(outcome.reason);
  }
}

function createProvider(env: Env): GeocodingProvider | null {
  if (env.GEOCODING_PROVIDER === 'none' || !env.GEOCODING_API_KEY) {
    return null;
  }

  const options: MapboxGeocodingOptions = {
    apiKey: env.GEOCODING_API_KEY,
    timeoutMs: env.GEOCODING_TIMEOUT_MS,
    country: env.GEOCODING_COUNTRY,
  };

  return new MapboxGeocodingProvider(options);
}
