import { GeocodingStatus } from '@prisma/client';
import type { EstablishmentLocationView } from './establishment-location.service';

/**
 * Location enrichment for a write the caller already confirmed.
 *
 * `view` is what the location service stored. `null` means the enrichment
 * could not read or persist after the establishment was saved: the confirmed
 * result is then returned without coordinates, because they may describe the
 * previous address and a point nobody verified is worse than no point.
 */
export function withLocation<Base extends { geocodingStatus?: GeocodingStatus }>(
  base: Base,
  view: EstablishmentLocationView | null,
): Base & Partial<EstablishmentLocationView> {
  if (view) {
    return { ...base, ...view };
  }

  return {
    ...base,
    latitude: null,
    longitude: null,
    // `ok` cannot stand without its coordinates: the caller sees "resolved on
    // a later read" instead of a stale success. An unknown status is also
    // reported as pending, never as a resolved location.
    geocodingStatus: statusWithoutCoordinates(base.geocodingStatus),
  };
}

function statusWithoutCoordinates(
  current: GeocodingStatus | undefined,
): GeocodingStatus {
  return current === undefined || current === GeocodingStatus.ok
    ? GeocodingStatus.pending
    : current;
}
