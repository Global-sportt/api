import { EstablishmentStatus, Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  loadVenueRatings,
  NO_VENUE_RATING,
} from '@/modules/reviews/venue-rating-summary';
import type { VenueRating } from '@/modules/reviews/venue-reviews.types';
import {
  freshCoordinates,
  type CoordinateSourceRow,
} from './establishment-coordinates';
import type { PublicVenueSummary } from './establishments-catalog.service';

/**
 * Piezas compartidas del catálogo público de sedes.
 *
 * Las usan el catálogo anónimo (`establishments-catalog.service.ts`) y el feed
 * personalizado de `venue-recommendations`: ambos publican la misma forma de
 * sede (`PublicVenueSummary`), leen las sedes activas igual y calculan la
 * distancia igual, sin PostGIS.
 */

const MAX_PHOTOS = 8;
const EARTH_RADIUS_METERS = 6_371_000;
const DEFAULT_PAGE_SIZE = 12;
const MAX_PAGE_SIZE = 48;

/** Punto del cliente que ordena por cercanía; siempre viaja completo. */
export interface CustomerPoint {
  latitude: number;
  longitude: number;
}

export const publicOperatingHourSelect = {
  dayOfWeek: true,
  opensAtMinutes: true,
  closesAtMinutes: true,
} satisfies Prisma.OperatingHourSelect;

export const publicSpaceSelect = {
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

export const publicCatalogSelect = {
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
    where: { status: 'active' },
    select: publicSpaceSelect,
    orderBy: { name: 'asc' },
  },
} satisfies Prisma.EstablishmentSelect;

export type CatalogRow = Prisma.EstablishmentGetPayload<{
  select: typeof publicCatalogSelect;
}>;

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

/**
 * Optional customer point: latitude and longitude always travel together;
 * sending only one of them is a 400.
 */
export function customerPoint(query: {
  latitude?: number;
  longitude?: number;
}): CustomerPoint | null {
  const hasLatitude = query.latitude !== undefined;
  const hasLongitude = query.longitude !== undefined;

  if (hasLatitude !== hasLongitude) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'latitude y longitude deben enviarse juntas.',
      [
        {
          field: hasLatitude ? 'longitude' : 'latitude',
          constraints: ['required'],
        },
      ],
    );
  }

  if (!hasLatitude || !hasLongitude) return null;

  return {
    latitude: query.latitude as number,
    longitude: query.longitude as number,
  };
}

/**
 * Tolerant city comparison: accepts the stored name (`Bogotá`) or its slug
 * (`bogota`). An empty filter matches every city.
 */
export function matchesCity(
  stored: string | null,
  filter: string | undefined,
): boolean {
  if (!filter) return true;
  if (!stored) return false;
  const key = slugKey(filter);
  return slugKey(stored) === key || stored.toLowerCase() === filter.toLowerCase();
}

type CatalogPrisma = Pick<PrismaService, 'establishment' | 'establishmentReview'>;

/**
 * Sede candidata: la forma pública con la distancia **sin redondear**. Es la
 * que decide si la sede entra en el radio y cómo se ordena; lo que sale por la
 * API pasa por `publishedVenueSummary`, que redondea la distancia a una décima.
 */
export type VenueCandidate = PublicVenueSummary;

/**
 * Sedes activas con su promedio de estrellas y, si el cliente envió su punto,
 * con su distancia sin redondear: es la lectura que comparten el catálogo
 * público y el feed personalizado de `venue-recommendations`. Las inactivas no
 * entran nunca.
 */
export async function loadActiveVenueCandidates(
  prisma: CatalogPrisma,
  point: CustomerPoint | null,
): Promise<VenueCandidate[]> {
  const rows = await prisma.establishment.findMany({
    where: { status: EstablishmentStatus.active },
    select: publicCatalogSelect,
  });
  const ratings = await loadVenueRatings(
    prisma,
    rows.map((row) => row.id),
  );

  return rows.map((row) =>
    toVenueCandidate(row, point, ratings.get(row.id) ?? NO_VENUE_RATING),
  );
}

/**
 * Sedes activas tal como se publican: con la distancia ya redondeada. El
 * catálogo anónimo no necesita el valor exacto; el feed sí, para decidir el
 * radio antes de publicar, y por eso lee `loadActiveVenueCandidates`.
 */
export async function loadActiveVenueSummaries(
  prisma: CatalogPrisma,
  point: CustomerPoint | null,
): Promise<PublicVenueSummary[]> {
  return (await loadActiveVenueCandidates(prisma, point)).map(
    publishedVenueSummary,
  );
}

/** Fila del catálogo → sede candidata, con su distancia sin redondear. */
export function toVenueCandidate(
  row: CatalogRow,
  point: CustomerPoint | null,
  rating: VenueRating,
): VenueCandidate {
  const photos = collectPhotos(row.spaces);

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    city: row.city,
    address: row.address,
    sports: collectSports(row.spaces),
    distanceKm: venueDistanceKm(point, row),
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

/** Sede candidata → forma pública: aquí, y solo aquí, se redondea la distancia. */
export function publishedVenueSummary(
  candidate: VenueCandidate,
): PublicVenueSummary {
  return {
    ...candidate,
    distanceKm: publishedDistanceKm(candidate.distanceKm),
  };
}

/**
 * Distancia en kilómetros a la sede, sin redondear: con ella se decide si la
 * sede entra en el radio y cómo se ordena. `null` si el cliente no envió su
 * punto o la sede no tiene coordenadas vigentes.
 */
export function venueDistanceKm(
  point: CustomerPoint | null,
  row: CoordinateSourceRow,
): number | null {
  const coordinates = freshCoordinates(row);
  if (!point || !coordinates) return null;
  return haversineMeters(point, coordinates) / 1000;
}

/**
 * Distancia que se publica: redondeada a una décima de km. Una sede a 25,04 km
 * conserva el valor exacto para quedar fuera de un radio de 25 km y aun así se
 * muestra como `25`.
 */
export function publishedDistanceKm(distanceKm: number | null): number | null {
  if (distanceKm === null) return null;
  return Math.round(distanceKm * 10) / 10;
}

/** Slice `page`/`pageSize` del contrato público: 1–48 por página, 12 por defecto. */
export function paginate<T>(
  items: readonly T[],
  page: number | undefined,
  pageSize: number | undefined,
): {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
} {
  const size = normalizePageSize(pageSize);
  const total = items.length;
  const totalPages = total === 0 ? 0 : Math.ceil(total / size);
  const current = Math.min(normalizePage(page), Math.max(totalPages, 1));
  const start = (current - 1) * size;

  return {
    items: items.slice(start, start + size),
    page: current,
    pageSize: size,
    total,
    totalPages,
  };
}

export function collectSports(
  spaces: ReadonlyArray<{ sport: string | null }>,
): string[] {
  return unique(
    spaces
      .map((space) => space.sport)
      .filter((sport): sport is string => Boolean(sport)),
  );
}

export function collectPhotos(
  spaces: ReadonlyArray<{ presentationImageUrl: string | null }>,
): string[] {
  return unique(
    spaces
      .map((space) => space.presentationImageUrl)
      .filter((url): url is string => Boolean(url)),
  ).slice(0, MAX_PHOTOS);
}

function normalizePage(value: number | undefined): number {
  return value && value >= 1 ? Math.floor(value) : 1;
}

function normalizePageSize(value: number | undefined): number {
  if (!value || value < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.floor(value), MAX_PAGE_SIZE);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
