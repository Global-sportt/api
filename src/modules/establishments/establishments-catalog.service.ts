import { Injectable } from '@nestjs/common';
import {
  EstablishmentStatus,
  Prisma,
  SpaceStatus,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import {
  loadVenueRatings,
  NO_VENUE_RATING,
  venueRating,
} from '@/modules/reviews/venue-rating-summary';
import type { VenueRating } from '@/modules/reviews/venue-reviews.types';
import {
  freshCoordinates,
  type CoordinateSourceRow,
} from './establishment-coordinates';
import type {
  ListPublicEstablishmentsQueryDto,
  PublicEstablishmentQueryDto,
} from './dto/public-establishments-query.dto';

const DEFAULT_PAGE_SIZE = 12;
const MAX_PAGE_SIZE = 48;
const MAX_PHOTOS = 8;
const EARTH_RADIUS_METERS = 6_371_000;

const publicOperatingHourSelect = {
  dayOfWeek: true,
  opensAtMinutes: true,
  closesAtMinutes: true,
} satisfies Prisma.OperatingHourSelect;

const publicSpaceSelect = {
  id: true,
  name: true,
  slug: true,
  sport: true,
  presentationImageUrl: true,
  operatingHours: {
    select: publicOperatingHourSelect,
    orderBy: [{ dayOfWeek: 'asc' }, { opensAtMinutes: 'asc' }],
  },
} satisfies Prisma.SpaceSelect;

const publicCatalogSelect = {
  id: true,
  name: true,
  slug: true,
  description: true,
  address: true,
  city: true,
  imageUrl: true,
  latitude: true,
  longitude: true,
  geocodingStatus: true,
  geocodingQueryHash: true,
  logoUrl: true,
  primaryColor: true,
  secondaryColor: true,
  bannerUrl: true,
  spaces: {
    where: { status: SpaceStatus.active },
    select: publicSpaceSelect,
    orderBy: { name: 'asc' },
  },
} satisfies Prisma.EstablishmentSelect;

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

type CatalogRow = Prisma.EstablishmentGetPayload<{
  select: typeof publicCatalogSelect;
}>;

type ProfileRow = Prisma.EstablishmentGetPayload<{
  select: typeof publicProfileSelect;
}>;

type CustomerPoint = { latitude: number; longitude: number };

/** Straight-line distance in meters between two points (haversine). */
export function haversineMeters(
  from: CustomerPoint,
  to: CustomerPoint,
): number {
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
  const deltaLat = toRadians(to.latitude - from.latitude);
  const deltaLng = toRadians(to.longitude - from.longitude);
  const a =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(toRadians(from.latitude)) *
      Math.cos(toRadians(to.latitude)) *
      Math.sin(deltaLng / 2) ** 2;

  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Lowercase, accent-free key used for slugs and tolerant comparisons. The
 * portal sends `/sedes/ciudad/:slug`, so the catalogue accepts both the stored
 * city name (`Bogotá`) and its slug (`bogota`).
 */
export function slugKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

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
    const customerPoint = clientPoint(query);
    const rows = await this.prisma.establishment.findMany({
      where: { status: EstablishmentStatus.active },
      select: publicCatalogSelect,
    });
    const ratings = await loadVenueRatings(
      this.prisma,
      rows.map((row) => row.id),
    );

    const city = query.city?.trim();
    const sport = query.sport?.trim();
    const items = rows
      .filter((row) => matchesCity(row.city, city))
      .filter((row) => matchesSport(row.spaces, sport))
      .map((row) =>
        toSummary(row, customerPoint, ratings.get(row.id) ?? NO_VENUE_RATING),
      )
      .sort((left, right) => compareSummaries(left, right, customerPoint !== null));

    const pageSize = normalizePageSize(query.pageSize);
    const total = items.length;
    const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
    const page = Math.min(normalizePage(query.page), Math.max(totalPages, 1));
    const start = (page - 1) * pageSize;

    return {
      items: items.slice(start, start + pageSize),
      page,
      pageSize,
      total,
      totalPages,
    };
  }

  async getPublicProfile(
    slug: string,
    query: PublicEstablishmentQueryDto = {},
  ): Promise<PublicVenueDetail> {
    const customerPoint = clientPoint(query);
    const row = await this.prisma.establishment.findUnique({
      where: { slug },
      select: publicProfileSelect,
    });

    if (!row || row.status !== EstablishmentStatus.active) {
      throw new AppError(
        404,
        'ESTABLISHMENT_NOT_FOUND',
        'El establecimiento no existe o no está disponible.',
      );
    }

    return toDetail(
      row,
      customerPoint,
      await venueRating(this.prisma, row.id),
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
      right.count - left.count || compareText(left.name, right.name),
  );
}

function normalizePage(value: number | undefined): number {
  return value && value >= 1 ? Math.floor(value) : 1;
}

function normalizePageSize(value: number | undefined): number {
  if (!value || value < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.floor(value), MAX_PAGE_SIZE);
}

function matchesCity(stored: string | null, filter: string | undefined): boolean {
  if (!filter) return true;
  if (!stored) return false;
  const key = slugKey(filter);
  return slugKey(stored) === key || stored.toLowerCase() === filter.toLowerCase();
}

function matchesSport(
  spaces: ReadonlyArray<{ sport: string | null }>,
  filter: string | undefined,
): boolean {
  if (!filter) return true;
  const key = slugKey(filter);
  return spaces.some((space) => {
    if (!space.sport) return false;
    return (
      slugKey(space.sport) === key ||
      space.sport.toLowerCase() === filter.toLowerCase()
    );
  });
}

function clientPoint(
  query: PublicEstablishmentQueryDto,
): CustomerPoint | null {
  const hasLatitude = query.latitude !== undefined;
  const hasLongitude = query.longitude !== undefined;

  if (hasLatitude !== hasLongitude) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'latitude y longitude deben enviarse juntas.',
      [{ field: hasLatitude ? 'longitude' : 'latitude', constraints: ['required'] }],
    );
  }

  if (!hasLatitude || !hasLongitude) return null;

  return {
    latitude: query.latitude as number,
    longitude: query.longitude as number,
  };
}

function distanceKm(
  customerPoint: CustomerPoint | null,
  row: CoordinateSourceRow,
): number | null {
  const coordinates = freshCoordinates(row);
  if (!customerPoint || !coordinates) return null;
  return Math.round(haversineMeters(customerPoint, coordinates) / 100) / 10;
}

function toSummary(
  row: CatalogRow,
  customerPoint: CustomerPoint | null,
  rating: VenueRating,
): PublicVenueSummary {
  const photos = collectPhotos(row.spaces);

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    city: row.city,
    address: row.address,
    sports: collectSports(row.spaces),
    distanceKm: distanceKm(customerPoint, row),
    logoUrl: row.logoUrl,
    primaryColor: row.primaryColor,
    secondaryColor: row.secondaryColor,
    bannerUrl: row.bannerUrl,
    imageUrl: row.imageUrl,
    photoUrl: photos[0] ?? row.imageUrl ?? row.logoUrl,
    ratingAverage: rating.average,
    ratingCount: rating.count,
  };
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
    distanceKm:
      customerPoint && coordinates
        ? Math.round(haversineMeters(customerPoint, coordinates) / 100) / 10
        : null,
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

function collectSports(
  spaces: ReadonlyArray<{ sport: string | null }>,
): string[] {
  return unique(
    spaces
      .map((space) => space.sport)
      .filter((sport): sport is string => Boolean(sport)),
  );
}

function collectPhotos(
  spaces: ReadonlyArray<{ presentationImageUrl: string | null }>,
): string[] {
  return unique(
    spaces
      .map((space) => space.presentationImageUrl)
      .filter((url): url is string => Boolean(url)),
  ).slice(0, MAX_PHOTOS);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

/**
 * Recomendación por estrellas: primero las mejor calificadas y al final las
 * sedes sin reseñas ("sin calificación" no es "cero estrellas"). A igualdad de
 * promedio se conserva el criterio de siempre: ciudad, cercanía, nombre e id.
 */
function compareSummaries(
  left: PublicVenueSummary,
  right: PublicVenueSummary,
  withDistance: boolean,
): number {
  const byRating = compareRating(left.ratingAverage, right.ratingAverage);
  if (byRating !== 0) return byRating;

  const byCity = compareText(left.city ?? '', right.city ?? '');
  if (byCity !== 0) return byCity;

  if (withDistance) {
    const byDistance = compareDistance(left.distanceKm, right.distanceKm);
    if (byDistance !== 0) return byDistance;
  }

  return compareText(left.name, right.name) || compareText(left.id, right.id);
}

/** Promedio descendente; las sedes sin promedio van al final. */
function compareRating(left: number | null, right: number | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return right - left;
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** Venues without coordinates go last: "no location" is not "very close". */
function compareDistance(left: number | null, right: number | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left - right;
}
