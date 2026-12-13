import { GeocodingStatus } from '@prisma/client';
import { geocodingQueryHash } from '@/modules/geocoding/geocoding-query';

export interface Coordinates {
  latitude: number;
  longitude: number;
}

/** Prisma `Decimal` (or a mock returning a number/string) → finite number. */
export function decimalToNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value === 'object' && value !== null && 'toNumber' in value) {
    const converted = (value as { toNumber: () => number }).toNumber();
    return Number.isFinite(converted) ? converted : null;
  }
  return null;
}

export interface CoordinateSourceRow {
  address: string | null;
  city: string | null;
  latitude: unknown;
  longitude: unknown;
  geocodingStatus: GeocodingStatus;
  geocodingQueryHash: string | null;
}

/**
 * Coordinates are only published when they were geocoded successfully **and**
 * the fingerprint still matches the current address and city. Otherwise the
 * row exposes `null`: a point for a previous address is worse than no point.
 */
export function freshCoordinates(row: CoordinateSourceRow): Coordinates | null {
  if (!row.address || !row.city) return null;
  if (row.geocodingStatus !== GeocodingStatus.ok) return null;
  if (row.geocodingQueryHash !== geocodingQueryHash(row.address, row.city)) {
    return null;
  }

  const latitude = decimalToNumber(row.latitude);
  const longitude = decimalToNumber(row.longitude);
  if (latitude === null || longitude === null) return null;

  return { latitude, longitude };
}
