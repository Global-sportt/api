import { Injectable, Optional } from '@nestjs/common';
import {
  BookingStatus,
  EstablishmentStatus,
  Prisma,
  SpaceStatus,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import {
  isStoredMediaUrl,
  MEDIA_URL_MAX_LENGTH,
  MEDIA_URL_PATTERN,
  normalizeMediaUrlInput,
} from '@/common/media/media-url';
import { isValidDateOnly } from '@/common/time/zoned-time';
import { AppConfigService } from '@/config/app-config.service';
import { assertSpaceLimit } from '@/common/plans/plan-limits';
import { PrismaService } from '@/prisma/prisma.service';
import type { CreateSpaceDto } from './dto/create-space.dto';
import type { ListSpacesQueryDto } from './dto/list-spaces-query.dto';
import type { UpdateSpaceDto } from './dto/update-space.dto';
import {
  slotOverlapsBookings,
  type BookingRange,
} from '@/modules/bookings/booking-slot';
import { SlotsService } from './slots.service';
import { assertValidOperatingHours } from './schedule.service';
import type {
  GeneratedSlot,
  SlotScheduleException,
} from './slot-generator.types';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The local date can be up to ±14 h from UTC midnight, so a ±1/2-day window
 * around the UTC date safely contains every booking that could overlap any
 * generated slot. The exact overlap is checked in memory per slot.
 */
function availabilityWindow(date: string): { start: Date; end: Date } {
  const base = new Date(`${date}T00:00:00.000Z`);
  return {
    start: new Date(base.getTime() - DAY_MS),
    end: new Date(base.getTime() + 2 * DAY_MS),
  };
}

/**
 * Booked/held slots are excluded for the public and tenant availability
 * endpoints. Pending holds count until `expires_at`; after that they are
 * ignored even if the 60 s expiry job has not run yet (Q7).
 */
function blockingBookingsWhere(window: {
  start: Date;
  end: Date;
}): Prisma.BookingWhereInput {
  return {
    startsAt: { gte: window.start, lt: window.end },
    endsAt: { gt: window.start },
    OR: [
      {
        status: {
          in: [BookingStatus.confirmed, BookingStatus.checked_in],
        },
      },
      {
        status: BookingStatus.pending_payment,
        expiresAt: { gt: new Date() },
      },
    ],
  };
}

function toBookingRanges(
  bookings: ReadonlyArray<{ startsAt: Date; endsAt: Date }> | undefined,
): BookingRange[] {
  return (bookings ?? []).map((booking) => ({
    startsAt: booking.startsAt,
    endsAt: booking.endsAt,
  }));
}

export interface OperatingHourResponse {
  dayOfWeek: number;
  opensAtMinutes: number;
  closesAtMinutes: number;
}

export interface SpaceListItem {
  id: string;
  name: string;
  slug: string;
  sport: string | null;
  presentationImageUrl: string | null;
  slotMinutes: number;
  bufferMinutes: number;
  /** Fixed hourly rate in minor units, serialized as a decimal string. */
  basePriceMinor: string | null;
  status: SpaceStatus;
  createdAt: string;
  updatedAt: string;
  operatingHours: OperatingHourResponse[];
}

export interface TenantAvailabilityResponse {
  date: string;
  timezone: string;
  currency: string;
  spaceId: string;
  slots: GeneratedSlot[];
}

export interface PublicAvailabilitySpace {
  id: string;
  name: string;
  slug: string;
  sport: string | null;
  presentationImageUrl: string | null;
  slotMinutes: number;
  bufferMinutes: number;
  slots: GeneratedSlot[];
}

/**
 * Flat convenience view of the public slots, so a consumer that only needs a
 * single timeline does not have to merge `spaces[].slots`.
 */
export interface PublicAvailabilitySlot extends GeneratedSlot {
  spaceId: string;
  spaceSlug: string;
}

export interface PublicAvailabilityResponse {
  date: string;
  timezone: string;
  currency: string;
  spaces: PublicAvailabilitySpace[];
  slots: PublicAvailabilitySlot[];
}

@Injectable()
export class SpacesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly slots: SlotsService,
    @Optional() private readonly config?: AppConfigService,
  ) {}

  async listSpaces(
    establishmentId: string,
    query: ListSpacesQueryDto = {},
  ): Promise<SpaceListItem[]> {
    await this.requireEstablishment(establishmentId);

    const where: Prisma.SpaceWhereInput = { establishmentId };
    if (query.status) {
      where.status = query.status;
    }
    const sport = query.sport?.trim();
    if (sport) {
      // Case-insensitive filter: PostgreSQL `mode: 'insensitive'`.
      where.sport = { equals: sport, mode: 'insensitive' };
    }

    const spaces = await this.prisma.space.findMany({
      where,
      orderBy: [{ status: 'asc' }, { name: 'asc' }],
      include: {
        operatingHours: { orderBy: { dayOfWeek: 'asc' } },
      },
    });

    return spaces.map((space) => toSpaceListItem(space));
  }

  /**
   * Creates a space inside the establishment. The slug is generated from the
   * name when omitted and is unique per establishment; the database unique
   * index is the concurrency authority and a collision is reported as 409.
   *
   * El plan, el conteo, la validación de cupo y la escritura corren dentro de
   * una transacción con la fila de la sede bloqueada: dos altas simultáneas no
   * pueden leer el mismo conteo y superar `PlanLimits.spaces`.
   */
  async createSpace(
    establishmentId: string,
    dto: CreateSpaceDto,
  ): Promise<SpaceListItem> {
    const input = parseCreateSpaceInput(dto);
    const space = await this.prisma.$transaction((tx) =>
      createSpaceWithQuota(tx, establishmentId, input, dto),
    );
    return toSpaceListItem(space);
  }

  /**
   * Partial update of a space. Only fields present in the body change; the
   * slug is immutable. Changing `status` (including to `maintenance`) never
   * touches bookings: existing reservations stay visible in the tenant lists.
   */
  async updateSpace(
    establishmentId: string,
    spaceId: string,
    dto: UpdateSpaceDto,
  ): Promise<SpaceListItem> {
    await this.requireEstablishment(establishmentId);

    const data: Prisma.SpaceUpdateInput = {};

    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) {
        throw validationError('name', 'El nombre de la cancha es obligatorio.');
      }
      data.name = name;
    }

    if (dto.sport !== undefined) {
      const sport = dto.sport.trim();
      if (!sport) {
        throw validationError('sport', 'El tipo de deporte es obligatorio.');
      }
      data.sport = sport;
    }

    if (dto.presentationImageUrl !== undefined) {
      data.presentationImageUrl = normalizeSpaceImageUrl(
        dto.presentationImageUrl,
        this.config?.r2Config?.publicBaseUrl,
      );
    }

    if (dto.slotMinutes !== undefined) data.slotMinutes = dto.slotMinutes;
    if (dto.bufferMinutes !== undefined) data.bufferMinutes = dto.bufferMinutes;
    if (dto.basePriceMinor !== undefined) {
      data.basePriceMinor = BigInt(dto.basePriceMinor);
    }
    if (dto.status !== undefined) data.status = dto.status;

    if (Object.keys(data).length === 0) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Debes indicar al menos un campo para actualizar.',
      );
    }

    const space = await this.prisma.space.findFirst({
      where: { id: spaceId, establishmentId },
      select: { id: true },
    });
    if (!space) {
      throw spaceNotFound();
    }

    const updated = await this.prisma.space.update({
      where: { id: space.id },
      data,
      include: {
        operatingHours: { orderBy: { dayOfWeek: 'asc' } },
      },
    });

    return toSpaceListItem(updated);
  }

  async getAvailability(
    establishmentId: string,
    spaceId: string,
    date: string,
  ): Promise<TenantAvailabilityResponse> {
    this.assertDate(date);

    const establishment = await this.requireEstablishment(establishmentId);
    const scheduleExceptionDate = toDateOnlyDate(date);
    const bookingWindow = availabilityWindow(date);

    const space = await this.prisma.space.findFirst({
      where: { id: spaceId, establishmentId },
      include: {
        operatingHours: true,
        priceRules: true,
        exceptions: { where: { date: scheduleExceptionDate } },
        bookings: {
          where: blockingBookingsWhere(bookingWindow),
          select: { startsAt: true, endsAt: true },
        },
      },
    });

    if (!space) {
      throw new AppError(
        404,
        'SPACE_NOT_FOUND',
        'La cancha no existe en este establecimiento.',
      );
    }

    const booked = toBookingRanges(space.bookings);
    const slots = this.slots.generate(
      {
        space: {
          id: space.id,
          slotMinutes: space.slotMinutes,
          bufferMinutes: space.bufferMinutes,
          basePriceMinor: space.basePriceMinor,
        },
        timezone: establishment.timezone,
        date,
        currency: establishment.currency,
        operatingHours: space.operatingHours,
        exception: toSlotException(space.exceptions[0]),
        priceRules: space.priceRules,
      },
      {
        isAvailable: (slot) => !slotOverlapsBookings(slot, booked),
      },
    );

    return {
      date,
      timezone: establishment.timezone,
      currency: establishment.currency,
      spaceId: space.id,
      slots,
    };
  }

  async getPublicAvailability(
    slug: string,
    date: string,
    spaceId?: string,
  ): Promise<PublicAvailabilityResponse> {
    this.assertDate(date);
    const scheduleExceptionDate = toDateOnlyDate(date);
    const bookingWindow = availabilityWindow(date);

    const establishment = await this.prisma.establishment.findUnique({
      where: { slug },
      select: {
        id: true,
        timezone: true,
        currency: true,
        status: true,
        spaces: {
          where: {
            status: SpaceStatus.active,
            ...(spaceId ? { id: spaceId } : {}),
          },
          orderBy: { name: 'asc' },
          include: {
            operatingHours: true,
            priceRules: true,
            bookings: {
              where: blockingBookingsWhere(bookingWindow),
              select: { startsAt: true, endsAt: true },
            },
          },
        },
      },
    });

    // A slug from another tenant or an inactive establishment is deliberately
    // indistinguishable from a missing one (RT-02 / NEG-02).
    if (!establishment || establishment.status !== EstablishmentStatus.active) {
      throw new AppError(
        404,
        'ESTABLISHMENT_NOT_FOUND',
        'El establecimiento no existe o no está disponible.',
      );
    }

    if (spaceId && establishment.spaces.length === 0) {
      throw new AppError(
        404,
        'SPACE_NOT_FOUND',
        'La cancha no existe en este establecimiento.',
      );
    }

    const exceptions = await this.prisma.scheduleException.findMany({
      where: {
        date: scheduleExceptionDate,
        spaceId: { in: establishment.spaces.map((space) => space.id) },
      },
    });
    const exceptionsBySpace = new Map<string, SlotScheduleException>();
    for (const exception of exceptions) {
      exceptionsBySpace.set(exception.spaceId, toSlotException(exception)!);
    }

    const spaces = establishment.spaces.map((space) => {
      const booked = toBookingRanges(space.bookings);

      return {
        id: space.id,
        name: space.name,
        slug: space.slug,
        sport: space.sport,
        presentationImageUrl: space.presentationImageUrl,
        slotMinutes: space.slotMinutes,
        bufferMinutes: space.bufferMinutes,
        slots: this.slots.generate(
          {
            space: {
              id: space.id,
              slotMinutes: space.slotMinutes,
              bufferMinutes: space.bufferMinutes,
              basePriceMinor: space.basePriceMinor,
            },
            timezone: establishment.timezone,
            date,
            currency: establishment.currency,
            operatingHours: space.operatingHours,
            exception: exceptionsBySpace.get(space.id) ?? null,
            priceRules: space.priceRules,
          },
          {
            isAvailable: (slot) => !slotOverlapsBookings(slot, booked),
          },
        ),
      };
    });

    return {
      date,
      timezone: establishment.timezone,
      currency: establishment.currency,
      spaces,
      slots: flattenPublicSlotList(spaces),
    };
  }

  private assertDate(date: string): void {
    if (!isValidDateOnly(date)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'date debe ser una fecha válida en formato YYYY-MM-DD.',
        [{ field: 'date', constraints: ['isCalendarDate'] }],
      );
    }
  }

  private async requireEstablishment(
    establishmentId: string,
  ): Promise<{
    id: string;
    timezone: string;
    currency: string;
    planId: string;
  }> {
    const establishment = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: { id: true, timezone: true, currency: true, planId: true },
    });

    if (!establishment) {
      throw establishmentNotFound();
    }

    return establishment;
  }
}

function toDateOnlyDate(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

type SpaceWithOperatingHours = Prisma.SpaceGetPayload<{
  include: { operatingHours: true };
}>;

function toSpaceListItem(space: SpaceWithOperatingHours): SpaceListItem {
  return {
    id: space.id,
    name: space.name,
    slug: space.slug,
    sport: space.sport,
    presentationImageUrl: space.presentationImageUrl,
    slotMinutes: space.slotMinutes,
    bufferMinutes: space.bufferMinutes,
    basePriceMinor:
      space.basePriceMinor === null || space.basePriceMinor === undefined
        ? null
        : space.basePriceMinor.toString(),
    status: space.status,
    createdAt: space.createdAt.toISOString(),
    updatedAt: space.updatedAt.toISOString(),
    operatingHours: space.operatingHours.map((hour) => ({
      dayOfWeek: hour.dayOfWeek,
      opensAtMinutes: hour.opensAtMinutes,
      closesAtMinutes: hour.closesAtMinutes,
    })),
  };
}

type ParsedCreateSpace = ReturnType<typeof parseCreateSpaceInput>;

async function lockEstablishmentForSpaceQuota(
  tx: Prisma.TransactionClient,
  establishmentId: string,
): Promise<{ planId: string }> {
  // `FOR UPDATE` serializa las altas de canchas de la sede entre sí y con
  // cambios de plan que actualicen la fila del establecimiento.
  const rows = await tx.$queryRaw<Array<{ plan_id: string }>>`
    SELECT id::text AS id, plan_id
    FROM establishments
    WHERE id = ${establishmentId}::uuid
    FOR UPDATE
  `;

  if (rows.length === 0) throw establishmentNotFound();
  return { planId: rows[0].plan_id };
}

async function createSpaceWithQuota(
  tx: Prisma.TransactionClient,
  establishmentId: string,
  input: ParsedCreateSpace,
  dto: CreateSpaceDto,
): Promise<SpaceWithOperatingHours> {
  const establishment = await lockEstablishmentForSpaceQuota(tx, establishmentId);
  const { name, sport, slug } = input;

  const existing = await tx.space.findUnique({
    where: { establishmentId_slug: { establishmentId, slug } },
    select: { id: true },
  });
  if (existing) {
    throw spaceSlugConflict(slug);
  }

  const currentSpaces = await tx.space.count({ where: { establishmentId } });
  assertSpaceLimit(establishment.planId, currentSpaces);

  // La grilla inicial se valida con las mismas reglas que el PUT de horarios
  // (rangos válidos y sin cruces dentro del día) antes de escribir nada.
  const operatingHours = dto.operatingHours ?? [];
  assertValidOperatingHours(operatingHours);

  try {
    return await tx.space.create({
      data: {
        establishmentId,
        name,
        slug,
        sport,
        slotMinutes: dto.slotMinutes ?? 60,
        bufferMinutes: dto.bufferMinutes ?? 0,
        status: dto.status ?? SpaceStatus.active,
        ...(dto.basePriceMinor !== undefined
          ? { basePriceMinor: BigInt(dto.basePriceMinor) }
          : {}),
        ...(operatingHours.length > 0
          ? {
              operatingHours: {
                create: operatingHours.map((hour) => ({
                  dayOfWeek: hour.dayOfWeek,
                  opensAtMinutes: hour.opensAtMinutes,
                  closesAtMinutes: hour.closesAtMinutes,
                })),
              },
            }
          : {}),
      },
      include: {
        operatingHours: { orderBy: { dayOfWeek: 'asc' } },
      },
    });
  } catch (error) {
    // El lock serializa las altas de la sede; el índice único sigue siendo el
    // respaldo si otra vía escribe el mismo slug.
    if (isUniqueConstraintViolation(error)) {
      throw spaceSlugConflict(slug);
    }
    throw error;
  }
}

function establishmentNotFound(): AppError {
  return new AppError(
    404,
    'ESTABLISHMENT_NOT_FOUND',
    'El establecimiento no existe.',
  );
}

/**
 * Lowercase, accent-free, hyphen-separated slug. Shared with the create flow
 * when the client omits `slug`.
 */
function slugifySpaceName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
}

function validationError(field: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field, constraints: ['required'] },
  ]);
}

function parseCreateSpaceInput(dto: CreateSpaceDto): {
  name: string;
  sport: string;
  slug: string;
} {
  const name = dto.name.trim();
  if (!name) {
    throw validationError('name', 'El nombre de la cancha es obligatorio.');
  }

  const sport = dto.sport.trim();
  if (!sport) {
    throw validationError('sport', 'El tipo de deporte es obligatorio.');
  }

  const slug = dto.slug ?? slugifySpaceName(name);
  if (!slug) {
    throw validationError(
      'slug',
      'No se pudo generar un slug desde el nombre; indica uno explícitamente.',
    );
  }

  return { name, sport, slug };
}

/**
 * Imagen de presentación de una cancha: misma regla que las imágenes del
 * perfil de la sede (`imageUrl`, `logoUrl`, `bannerUrl`). Vacío o `null`
 * limpian la portada.
 */
function normalizeSpaceImageUrl(
  value: string | null,
  base: string | null | undefined,
): string | null {
  const url = normalizeMediaUrlInput(value);
  if (url === null) return null;

  if (url.length > MEDIA_URL_MAX_LENGTH) {
    throw validationError(
      'presentationImageUrl',
      `presentationImageUrl no puede superar ${MEDIA_URL_MAX_LENGTH} caracteres.`,
    );
  }

  if (!MEDIA_URL_PATTERN.test(url)) {
    throw validationError(
      'presentationImageUrl',
      'presentationImageUrl debe ser una URL https o un asset empaquetado que empieza por /.',
    );
  }

  if (!isStoredMediaUrl(url, base)) {
    throw validationError(
      'presentationImageUrl',
      'presentationImageUrl debe ser una URL https del dominio de imágenes configurado.',
    );
  }

  return url;
}

function spaceSlugConflict(slug: string): AppError {
  return new AppError(
    409,
    'SPACE_SLUG_CONFLICT',
    `Ya existe una cancha con el slug "${slug}" en este establecimiento.`,
    [{ field: 'slug', constraints: ['unique'] }],
  );
}

function spaceNotFound(): AppError {
  return new AppError(
    404,
    'SPACE_NOT_FOUND',
    'La cancha no existe en este establecimiento.',
  );
}

/**
 * Prisma reports a composite unique violation as `P2002` regardless of which
 * index fired. In `createSpace` the only unique index on the written columns
 * is `(establishment_id, slug)`, so the mapping is unambiguous.
 */
function isUniqueConstraintViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

function toSlotException(
  exception:
    | {
        date: Date;
        isClosed: boolean;
        opensAtMinutes: number | null;
        closesAtMinutes: number | null;
        reason: string | null;
      }
    | undefined,
): SlotScheduleException | null {
  if (!exception) return null;

  return {
    date: exception.date.toISOString().slice(0, 10),
    isClosed: exception.isClosed,
    opensAtMinutes: exception.opensAtMinutes,
    closesAtMinutes: exception.closesAtMinutes,
    reason: exception.reason,
  };
}

function flattenPublicSlotList(
  spaces: PublicAvailabilitySpace[],
): PublicAvailabilitySlot[] {
  return spaces
    .flatMap((space) =>
      space.slots.map((slot) => ({
        ...slot,
        spaceId: space.id,
        spaceSlug: space.slug,
      })),
    )
    .sort(
      (left, right) =>
        left.startsAt.localeCompare(right.startsAt) ||
        left.spaceId.localeCompare(right.spaceId),
    );
}
