import { Injectable } from '@nestjs/common';
import { GeocodingStatus, type Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import { PrismaService } from '@/prisma/prisma.service';
import { geocodingQueryHash } from '@/modules/geocoding/geocoding-query';
import { GeocodingService } from '@/modules/geocoding/geocoding.service';
import type { GeocodingResult } from '@/modules/geocoding/geocoding.types';
import { decimalToNumber } from './establishment-coordinates';

/** Same fields the tenant profile response exposes. */
export const establishmentLocationSelect = {
  city: true,
  latitude: true,
  longitude: true,
  geocodingStatus: true,
} satisfies Prisma.EstablishmentSelect;

export interface EstablishmentLocationView {
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  geocodingStatus: GeocodingStatus;
}

interface LocationRow {
  city: string | null;
  latitude: unknown;
  longitude: unknown;
  geocodingStatus: GeocodingStatus;
}

/** Address and city a geocode result belongs to. */
interface LocationQuery {
  address: string;
  city: string;
}

/** Location columns as they are cleared before a new geocode. */
const CLEARED_LOCATION = {
  latitude: null,
  longitude: null,
  geocodingStatus: GeocodingStatus.pending,
  geocodingQueryHash: null,
  geocodedAt: null,
} satisfies Prisma.EstablishmentUpdateManyMutationInput;

/**
 * Keeps `establishments.latitude/longitude` in sync with the authoritative
 * address, one geocoder call per address change.
 *
 * Stale coordinates are cleared before the provider is called and are never
 * exposed with a mismatching `geocoding_query_hash`. A provider failure is
 * recorded as `failed`; it never fails the establishment write.
 *
 * Every write is conditional on the address and city read at the start, so a
 * geocode that finishes after a later edition can never overwrite that
 * edition's location: the newer address keeps its own row.
 */
@Injectable()
export class EstablishmentLocationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly geocoding: GeocodingService,
    private readonly logger: AppLogger,
  ) {}

  /**
   * Best-effort enrichment for a write that is already committed.
   *
   * The establishment is saved before this runs, so a read or persist error
   * here must not turn the request into an error the client would retry: the
   * failure is logged without address, city, coordinates or user data and the
   * caller decides what to answer.
   */
  async trySync(establishmentId: string): Promise<EstablishmentLocationView | null> {
    try {
      return await this.sync(establishmentId);
    } catch (error) {
      this.logger.raw.warn(
        {
          event: 'establishment.location_sync_failed',
          establishmentId,
          code: locationFailureCode(error),
        },
        'establishment.location_sync_failed',
      );

      return null;
    }
  }

  async sync(establishmentId: string): Promise<EstablishmentLocationView> {
    const current = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: {
        id: true,
        address: true,
        city: true,
        latitude: true,
        longitude: true,
        geocodingStatus: true,
        geocodingQueryHash: true,
      },
    });

    if (!current) {
      throw new AppError(
        404,
        'ESTABLISHMENT_NOT_FOUND',
        'El establecimiento no existe.',
      );
    }

    if (!current.address || !current.city) {
      // An address was cleared: any stored point now belongs to nothing.
      if (
        current.latitude === null &&
        current.longitude === null &&
        current.geocodingQueryHash === null
      ) {
        return toView(current);
      }

      const cleared = await this.writeLocation(
        establishmentId,
        { address: current.address, city: current.city },
        CLEARED_LOCATION,
      );

      return cleared.view;
    }

    const query: LocationQuery = {
      address: current.address,
      city: current.city,
    };
    const hash = geocodingQueryHash(query.address, query.city);
    const stale = current.geocodingQueryHash !== hash;
    const fresh =
      !stale &&
      current.geocodingStatus === GeocodingStatus.ok &&
      current.latitude !== null &&
      current.longitude !== null;

    if (fresh) {
      return toView(current);
    }

    if (stale) {
      // Clear first: while the provider is being called the establishment must
      // not keep a point that belongs to the previous address. A later edition
      // that already moved the address owns the row and is left untouched.
      const cleared = await this.writeLocation(
        establishmentId,
        query,
        CLEARED_LOCATION,
      );
      if (cleared.superseded) return cleared.view;
    }

    const result = await this.geocoding.geocode(query);

    return this.persist(establishmentId, query, hash, result);
  }

  private async persist(
    establishmentId: string,
    query: LocationQuery,
    hash: string,
    result: GeocodingResult,
  ): Promise<EstablishmentLocationView> {
    const written = await this.writeLocation(
      establishmentId,
      query,
      result.status === 'ok'
        ? {
            latitude: result.latitude,
            longitude: result.longitude,
            geocodingStatus: GeocodingStatus.ok,
            geocodingQueryHash: hash,
            geocodedAt: new Date(),
          }
        : {
            latitude: null,
            longitude: null,
            geocodingStatus:
              result.status === 'unavailable'
                ? GeocodingStatus.pending
                : GeocodingStatus.failed,
            // The hash is kept so a later sync of the same address retries
            // without being treated as a new address; status != ok drives the
            // retry.
            geocodingQueryHash: hash,
            geocodedAt: null,
          },
    );

    if (!written.superseded && result.status !== 'ok') {
      this.logger.raw.info(
        {
          event: 'establishment.geocoding_pending',
          establishmentId,
          status: result.status,
          reason: result.reason,
        },
        'establishment.geocoding_pending',
      );
    }

    return written.view;
  }

  /**
   * Conditional write: it only lands while the row still holds the address and
   * city the geocode was computed for. Zero updated rows mean a later edition
   * changed them, so its own result is returned instead of being overwritten.
   */
  private async writeLocation(
    establishmentId: string,
    expected: { address: string | null; city: string | null },
    data: Prisma.EstablishmentUpdateManyMutationInput,
  ): Promise<{ view: EstablishmentLocationView; superseded: boolean }> {
    const written = await this.prisma.establishment.updateMany({
      where: {
        id: establishmentId,
        address: expected.address,
        city: expected.city,
      },
      data,
    });

    return {
      view: await this.read(establishmentId),
      superseded: written.count === 0,
    };
  }

  private async read(establishmentId: string): Promise<EstablishmentLocationView> {
    const row = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: establishmentLocationSelect,
    });

    if (!row) {
      throw new AppError(
        404,
        'ESTABLISHMENT_NOT_FOUND',
        'El establecimiento no existe.',
      );
    }

    return toView(row);
  }
}

/** Diagnostic code only: never the address, the city or the row values. */
function locationFailureCode(error: unknown): string {
  return error instanceof AppError ? error.code : 'UNEXPECTED_ERROR';
}

function toView(row: LocationRow): EstablishmentLocationView {
  const latitude = decimalToNumber(row.latitude);
  const longitude = decimalToNumber(row.longitude);

  return {
    city: row.city,
    // Both coordinates come from the same geocoder response; a half pair is
    // treated as no location.
    latitude: latitude !== null && longitude !== null ? latitude : null,
    longitude: latitude !== null && longitude !== null ? longitude : null,
    geocodingStatus: row.geocodingStatus,
  };
}
