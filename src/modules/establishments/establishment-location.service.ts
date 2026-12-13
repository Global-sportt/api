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

/**
 * Keeps `establishments.latitude/longitude` in sync with the authoritative
 * address, one geocoder call per address change.
 *
 * Stale coordinates are cleared before the provider is called and are never
 * exposed with a mismatching `geocoding_query_hash`. A provider failure is
 * recorded as `failed`; it never fails the establishment write.
 */
@Injectable()
export class EstablishmentLocationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly geocoding: GeocodingService,
    private readonly logger: AppLogger,
  ) {}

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
        current.latitude !== null ||
        current.longitude !== null ||
        current.geocodingQueryHash !== null
      ) {
        const cleared = await this.prisma.establishment.update({
          where: { id: establishmentId },
          data: {
            latitude: null,
            longitude: null,
            geocodingStatus: GeocodingStatus.pending,
            geocodingQueryHash: null,
            geocodedAt: null,
          },
          select: establishmentLocationSelect,
        });
        return toView(cleared);
      }

      return toView(current);
    }

    const hash = geocodingQueryHash(current.address, current.city);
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
      // not keep a point that belongs to the previous address.
      await this.prisma.establishment.update({
        where: { id: establishmentId },
        data: {
          latitude: null,
          longitude: null,
          geocodingStatus: GeocodingStatus.pending,
          geocodingQueryHash: null,
          geocodedAt: null,
        },
      });
    }

    const result = await this.geocoding.geocode({
      address: current.address,
      city: current.city,
    });

    return this.persist(establishmentId, hash, result);
  }

  private async persist(
    establishmentId: string,
    hash: string,
    result: GeocodingResult,
  ): Promise<EstablishmentLocationView> {
    if (result.status === 'ok') {
      const updated = await this.prisma.establishment.update({
        where: { id: establishmentId },
        data: {
          latitude: result.latitude,
          longitude: result.longitude,
          geocodingStatus: GeocodingStatus.ok,
          geocodingQueryHash: hash,
          geocodedAt: new Date(),
        },
        select: establishmentLocationSelect,
      });

      return toView(updated);
    }

    const updated = await this.prisma.establishment.update({
      where: { id: establishmentId },
      data: {
        latitude: null,
        longitude: null,
        geocodingStatus:
          result.status === 'unavailable'
            ? GeocodingStatus.pending
            : GeocodingStatus.failed,
        // The hash is kept so a later sync of the same address retries without
        // being treated as a new address; status != ok drives the retry.
        geocodingQueryHash: hash,
        geocodedAt: null,
      },
      select: establishmentLocationSelect,
    });

    this.logger.raw.info(
      {
        event: 'establishment.geocoding_pending',
        establishmentId,
        status: result.status,
        reason: result.reason,
      },
      'establishment.geocoding_pending',
    );

    return toView(updated);
  }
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
