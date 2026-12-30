import { Injectable } from '@nestjs/common';
import { EstablishmentStatus, Prisma, SpaceStatus } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { venueRatingOrEmpty } from '@/modules/reviews/venue-rating-summary';
import type { VenueRating } from '@/modules/reviews/venue-reviews.types';
import { establishmentNotFound } from './active-establishment';
import { freshCoordinates } from './establishment-coordinates';
import {
  collectPhotos,
  collectSports,
  customerPoint,
  loadActiveVenueCandidates,
  matchesCity,
  paginate,
  publicCatalogSelect,
  publishedDistanceKm,
  publishedVenueSummary,
  slugKey,
  venueDistanceKm,
  type CustomerPoint,
} from './public-venue-catalog';
import { compareVenueText, sortVenueSummaries } from './venue-ranking';
import type {
  ListPublicEstablishmentsQueryDto,
  PublicEstablishmentQueryDto,
} from './dto/public-establishments-query.dto';

/** Public profile: contact and policies, never payment or key material. */
const publicProfileSelect = {
  ...publicCatalogSelect,
  timezone: true,
  currency: true,
  contactPhone: true,
  contactEmail: true,
  cancellationPolicy: true,
  usagePolicy: true,
  rules: true,
  status: true,
} satisfies Prisma.EstablishmentSelect;

export interface PublicOperatingHour {
  dayOfWeek: number;
  opensAtMinutes: number;
  closesAtMinutes: number;
}

export interface PublicVenueSpace {
  id: string;
  name: string;
  sport: string | null;
  photoUrl: string | null;
  operatingHours: PublicOperatingHour[];
}

export interface PublicVenueSummary {
  id: string;
  slug: string;
  name: string;
  city: string | null;
  address: string | null;
  sports: string[];
  /** Distance in kilometres; null without a customer point or coordinates. */
  distanceKm: number | null;
  logoUrl: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  bannerUrl: string | null;
  /** Foto principal de la sede (misma URL que edita `imageUrl`). */
  imageUrl: string | null;
  /** Portada: primera foto de cancha, o la foto de la sede, o el logo. */
  photoUrl: string | null;
  /** Promedio de estrellas con un decimal; `null` si la sede no tiene reseñas. */
  ratingAverage: number | null;
  /** Número de reseñas que forman el promedio. */
  ratingCount: number;
}

export interface PublicVenuePage {
  items: PublicVenueSummary[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface PublicVenueDetail {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  city: string | null;
  address: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  cancellationPolicy: string | null;
  usagePolicy: string | null;
  rules: string | null;
  timezone: string;
  currency: string;
  latitude: number | null;
  longitude: number | null;
  distanceKm: number | null;
  sports: string[];
  photos: string[];
  imageUrl: string | null;
  logoUrl: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  bannerUrl: string | null;
  /** Promedio de estrellas con un decimal; `null` si la sede no tiene reseñas. */
  ratingAverage: number | null;
  /** Número de reseñas que forman el promedio. */
  ratingCount: number;
  spaces: PublicVenueSpace[];
}

export interface PublicFilterOption {
  slug: string;
  name: string;
  count: number;
}

export interface PublicCatalogFilters {
  cities: PublicFilterOption[];
  sports: PublicFilterOption[];
}

type ProfileRow = Prisma.EstablishmentGetPayload<{
  select: typeof publicProfileSelect;
}>;

@Injectable()
export class EstablishmentsCatalogService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Active venues only. Filtering and distance ordering happen in the service
   * because the point is stored as plain decimals: no fake distance and no
   * PostGIS dependency.
   */
  async listPublic(
    query: ListPublicEstablishmentsQueryDto = {},
  ): Promise<PublicVenuePage> {
    const point = customerPoint(query);
    const city = query.city?.trim();
    const sport = query.sport?.trim();
    // Se ordena con la distancia sin redondear: el desempate por cercanía usa
    // el valor real, y el redondeo a una décima se aplica al publicar. Así dos
    // sedes a 3,04 y 3,01 km no quedan empatadas en 3 km y ordenadas por nombre.
    const items = sortVenueSummaries(
      (await loadActiveVenueCandidates(this.prisma, point))
        .filter((venue) => matchesCity(venue.city, city))
        .filter((venue) => matchesSport(venue.sports, sport)),
      { withCity: true, withDistance: point !== null },
    ).map(publishedVenueSummary);

    return paginate(items, query.page, query.pageSize);
  }

  async getPublicProfile(
    slug: string,
    query: PublicEstablishmentQueryDto = {},
  ): Promise<PublicVenueDetail> {
    const point = customerPoint(query);
    const row = await this.prisma.establishment.findUnique({
      where: { slug },
      select: publicProfileSelect,
    });

    if (!row || row.status !== EstablishmentStatus.active) {
      throw establishmentNotFound();
    }

    return toDetail(
      row,
      point,
      await venueRatingOrEmpty(this.prisma, row.id),
    );
  }

  /** Distinct cities and sports of the active venues, for the page filters. */
  async listPublicFilters(): Promise<PublicCatalogFilters> {
    const rows = await this.prisma.establishment.findMany({
      where: { status: EstablishmentStatus.active },
      select: {
        city: true,
        spaces: {
          where: { status: SpaceStatus.active },
          select: { sport: true },
        },
      },
    });

    const cities = new Map<string, PublicFilterOption>();
    const sports = new Map<string, PublicFilterOption>();

    for (const row of rows) {
      const cityName = row.city?.trim();
      if (cityName) {
        const slug = slugKey(cityName);
        if (slug) addOption(cities, slug, cityName);
      }

      for (const space of row.spaces) {
        const sportName = space.sport?.trim();
        if (!sportName) continue;
        const slug = slugKey(sportName);
        if (slug) addOption(sports, slug, sportName);
      }
    }

    return {
      cities: sortOptions([...cities.values()]),
      sports: sortOptions([...sports.values()]),
    };
  }
}

function addOption(
  options: Map<string, PublicFilterOption>,
  slug: string,
  name: string,
): void {
  const existing = options.get(slug);
  if (existing) {
    existing.count += 1;
    return;
  }
  options.set(slug, { slug, name, count: 1 });
}

function sortOptions(options: PublicFilterOption[]): PublicFilterOption[] {
  return options.sort(
    (left, right) =>
      right.count - left.count || compareVenueText(left.name, right.name),
  );
}

function matchesSport(
  sports: ReadonlyArray<string>,
  filter: string | undefined,
): boolean {
  if (!filter) return true;
  const key = slugKey(filter);
  return sports.some(
    (sport) =>
      slugKey(sport) === key || sport.toLowerCase() === filter.toLowerCase(),
  );
}

function toDetail(
  row: ProfileRow,
  customerPoint: CustomerPoint | null,
  rating: VenueRating,
): PublicVenueDetail {
  const coordinates = freshCoordinates(row);

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    city: row.city,
    address: row.address,
    contactPhone: row.contactPhone,
    contactEmail: row.contactEmail,
    cancellationPolicy: row.cancellationPolicy,
    usagePolicy: row.usagePolicy,
    rules: row.rules,
    timezone: row.timezone,
    currency: row.currency,
    latitude: coordinates?.latitude ?? null,
    longitude: coordinates?.longitude ?? null,
    distanceKm: publishedDistanceKm(venueDistanceKm(customerPoint, row)),
    sports: collectSports(row.spaces),
    photos: collectPhotos(row.spaces),
    imageUrl: row.imageUrl,
    logoUrl: row.logoUrl,
    primaryColor: row.primaryColor,
    secondaryColor: row.secondaryColor,
    bannerUrl: row.bannerUrl,
    ratingAverage: rating.average,
    ratingCount: rating.count,
    spaces: row.spaces.map((space) => ({
      id: space.id,
      name: space.name,
      sport: space.sport,
      photoUrl: space.presentationImageUrl,
      operatingHours: space.operatingHours.map((hour) => ({
        dayOfWeek: hour.dayOfWeek,
        opensAtMinutes: hour.opensAtMinutes,
        closesAtMinutes: hour.closesAtMinutes,
      })),
    })),
  };
}

/**
 * El orden del catálogo (`sortVenueSummaries`) es el mismo del feed
 * personalizado: promedio, ciudad, cercanía, nombre e id.
 */
