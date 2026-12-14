import { createHash } from 'node:crypto';

/**
 * Collapses whitespace and lowercases the address components before they are
 * sent to the provider. The same normalization feeds the hash, so a cosmetic
 * edit (extra spaces or casing) never triggers a second paid call.
 */
export function normalizeGeocodingText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Stable fingerprint of the geocoding query. `geocoding_query_hash` stores it
 * so a stored point can be proven to belong to the current address and city.
 */
export function geocodingQueryHash(address: string, city: string): string {
  return createHash('sha256')
    .update(`${normalizeGeocodingText(address)}|${normalizeGeocodingText(city)}`)
    .digest('hex');
}
