import { Inject, Injectable, Optional } from '@nestjs/common';
import { BookingStatus, Prisma, ShiftStatus } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { lockEstablishmentDay } from '@/common/db/advisory-lock';
import { AppLogger } from '@/common/logging/app-logger.service';
import {
  AUTHORIZATION_SERVICE,
  AUTHZ_PERMISSION_RESOLVER,
  type AuthorizationService,
  type PermissionResolver,
} from '@/common/authz/authorization.types';
import {
  getZonedDateTimeParts,
  isValidDateOnly,
  wallClockToUtc,
} from '@/common/time/zoned-time';
import { PrismaService } from '@/prisma/prisma.service';
import { isUniqueViolation } from './booking-errors';
import type { ListDayClosesQueryDto } from './dto/day-close.dto';
import {
  EstablishmentNoticesService,
  type DayClosedNoticeInput,
} from './establishment-notices.service';

/** Rango máximo que un listado de cierres puede abarcar, en días inclusivos. */
export const DAY_CLOSE_MAX_RANGE_DAYS = 92;

/**
 * Estados que entran en la foto del cierre. `no_show` suma al total y al
 * conteo de reservas (es una reserva que consumió la franja); `cancelled`,
 * `expired` y `pending_payment` quedan fuera.
 */
const INCLUDED_BOOKING_STATUSES: readonly BookingStatus[] = [
  BookingStatus.confirmed,
  BookingStatus.checked_in,
  BookingStatus.completed,
  BookingStatus.no_show,
];

const INCLUDED_STATUS_SET = new Set<BookingStatus>(INCLUDED_BOOKING_STATUSES);

export interface DayBookingSnapshotRow {
  spaceId: string;
  status: BookingStatus;
  totalMinor: bigint;
}

export interface DaySpaceSnapshot {
  spaceId: string;
  bookingsCount: number;
  noShowCount: number;
  totalMinor: bigint;
}

export interface DaySnapshot {
  bookingsCount: number;
  noShowCount: number;
  cancelledCount: number;
  totalMinor: bigint;
  spaces: DaySpaceSnapshot[];
}

export interface DayCloseSpaceTotalResponse {
  spaceId: string;
  bookingsCount: number;
  noShowCount: number;
  totalMinor: string;
}

export interface DayCloseResponse {
  id: string;
  establishmentId: string;
  date: string;
  closedAt: string;
  closedByUserId: string;
  reopenedAt: string | null;
  reopenedByUserId: string | null;
  bookingsCount: number;
  noShowCount: number;
  cancelledCount: number;
  totalMinor: string;
  shiftsCount: number;
  shiftsTotalMinor: string;
  shiftAdjustmentsMinor: string;
  openShiftsCount: number;
  currency: string;
  spaceTotals: DayCloseSpaceTotalResponse[];
}

export interface DayShiftAggregate {
  shiftsCount: number;
  shiftsTotalMinor: bigint;
  shiftAdjustmentsMinor: bigint;
  openShiftsCount: number;
}

export interface CloseDayOptions {
  /** Dueño/plataforma: permite cerrar el día dejando turnos abiertos. */
  overrideOpenShifts?: boolean;
}

export interface CloseDayResult {
  dayClose: DayCloseResponse;
  /** False when the snapshot of a reopened day was recalculated. */
  created: boolean;
}

interface PersistDayCloseInput {
  actorId: string;
  establishmentId: string;
  localDate: string;
  establishment: { name: string; timezone: string; currency: string };
  bounds: { start: Date; end: Date };
  closedAt: Date;
  /** Dueño/plataforma: permite cerrar el día dejando turnos abiertos. */
  overrideOpenShifts: boolean;
}

interface PersistedDayClose {
  row: DayCloseWithTotals;
  created: boolean;
  snapshot: DaySnapshot;
  shifts: DayShiftAggregate;
}

type DayCloseWithTotals = Prisma.DayCloseGetPayload<{
  include: { spaceTotals: true };
}>;

/**
 * Calcula la foto diaria a partir de las reservas cuyo `startsAt` cae en el
 * día local. La regla de inclusión vive aquí (y no en SQL) para que sea
 * verificable de forma aislada: canceladas, expiradas y holds no suman.
 */
export function summarizeDayBookings(
  rows: readonly DayBookingSnapshotRow[],
): DaySnapshot {
  const perSpace = new Map<string, DaySpaceSnapshot>();
  let bookingsCount = 0;
  let noShowCount = 0;
  let cancelledCount = 0;
  let totalMinor = 0n;

  for (const row of rows) {
    if (row.status === BookingStatus.cancelled) {
      cancelledCount += 1;
      continue;
    }

    if (!INCLUDED_STATUS_SET.has(row.status)) continue;

    const current = perSpace.get(row.spaceId) ?? {
      spaceId: row.spaceId,
      bookingsCount: 0,
      noShowCount: 0,
      totalMinor: 0n,
    };

    current.bookingsCount += 1;
    current.totalMinor += row.totalMinor;
    if (row.status === BookingStatus.no_show) current.noShowCount += 1;
    perSpace.set(row.spaceId, current);

    bookingsCount += 1;
    totalMinor += row.totalMinor;
    if (row.status === BookingStatus.no_show) noShowCount += 1;
  }

  return {
    bookingsCount,
    noShowCount,
    cancelledCount,
    totalMinor,
    spaces: [...perSpace.values()].sort((a, b) =>
      a.spaceId.localeCompare(b.spaceId),
    ),
  };
}

/**
 * Agrega los turnos del día local para el cierre diario. Solo cuentan las
 * fotos vigentes (no reabiertas); los turnos abiertos se informan aparte para
 * poder bloquear el cierre o exigir override del dueño.
 */
export async function summarizeDayShifts(
  prisma: Pick<PrismaService, 'shift' | 'shiftClose'>,
  establishmentId: string,
  localDate: string,
): Promise<DayShiftAggregate> {
  const shiftDate = dateOnlyToUtc(localDate);
  const [openShiftsCount, closes] = await Promise.all([
    prisma.shift.count({
      where: {
        establishmentId,
        date: shiftDate,
        status: ShiftStatus.open,
      },
    }),
    prisma.shiftClose.findMany({
      where: {
        establishmentId,
        reopenedAt: null,
        shift: { date: shiftDate },
      },
      select: { totalMinor: true, adjustmentsTotalMinor: true },
    }),
  ]);

  return {
    shiftsCount: closes.length,
    shiftsTotalMinor: closes.reduce((total, row) => total + row.totalMinor, 0n),
    shiftAdjustmentsMinor: closes.reduce(
      (total, row) => total + row.adjustmentsTotalMinor,
      0n,
    ),
    openShiftsCount,
  };
}

/** Fecha local (YYYY-MM-DD) de un instante en la zona horaria de la sede. */
export function formatLocalDate(instant: Date, timezone: string): string {
  const parts = getZonedDateTimeParts(instant, timezone);
  return [
    String(parts.year).padStart(4, '0'),
    String(parts.month).padStart(2, '0'),
    String(parts.day).padStart(2, '0'),
  ].join('-');
}

/**
 * Guard reutilizable del bloqueo operativo: un día con cierre vigente (no
 * reabierto) no admite crear, mover ni cancelar reservas. Lo usan las rutas de
 * reservas antes de escribir.
 */
export async function assertDayNotClosed(
  prisma: Pick<PrismaService, 'dayClose'>,
  establishmentId: string,
  localDate: string,
): Promise<void> {
  const close = await prisma.dayClose.findUnique({
    where: {
      establishmentId_date: {
        establishmentId,
        date: dateOnlyToUtc(localDate),
      },
    },
    select: { reopenedAt: true },
  });

  if (close && close.reopenedAt === null) {
    throw new AppError(
      409,
      'DAY_CLOSED',
      `El día ${localDate} está cerrado; no admite cambios en reservas.`,
    );
  }
}

/**
 * Variante por instante: resuelve el día local con la zona horaria de la sede
 * y aplica el mismo guard. Evita que cada ruta reimplemente la conversión.
 */
export async function assertDayOpenForInstant(
  prisma: Pick<PrismaService, 'dayClose'>,
  establishmentId: string,
  startsAt: Date,
  timezone: string,
): Promise<void> {
  await assertDayNotClosed(
    prisma,
    establishmentId,
    formatLocalDate(startsAt, timezone),
  );
}

@Injectable()
export class DayCloseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: AppLogger,
    private readonly notices: EstablishmentNoticesService,
    @Optional()
    @Inject(AUTHZ_PERMISSION_RESOLVER)
    private readonly permissions?: PermissionResolver,
    @Optional()
    @Inject(AUTHORIZATION_SERVICE)
    private readonly authorization?: AuthorizationService,
  ) {}

  /**
   * Cierra el día local de la sede y congela los totales. Un día ya cerrado
   * responde 409; si fue reabierto, se recalcula la foto sobre el mismo
   * registro (no se crea uno nuevo).
   *
   * La foto, el aviso al Dueño y su push se escriben en una sola transacción,
   * serializada con abrir/cerrar/reabrir turnos del día: el agregado de turnos
   * se lee dentro de esa transacción, así no puede quedar desalineado con el
   * estado que se confirma.
   */
  async closeDay(
    actorId: string,
    establishmentId: string,
    date: string,
    options: CloseDayOptions = {},
  ): Promise<CloseDayResult> {
    const localDate = requireDateOnly(date, 'date');
    const establishment = await this.loadEstablishment(establishmentId);
    const overrideOpenShifts = options.overrideOpenShifts === true;

    // El override es del Dueño: se autoriza antes de abrir la transacción, y
    // aplicar el flag sin ese permiso falla incluso si al final no hubiera
    // turnos abiertos.
    if (overrideOpenShifts) {
      await this.assertOverrideAllowed(actorId, establishmentId);
    }

    let result: PersistedDayClose;

    try {
      result = await this.persistDayClose({
        actorId,
        establishmentId,
        localDate,
        establishment,
        bounds: localDayBounds(localDate, establishment.timezone),
        closedAt: new Date(),
        overrideOpenShifts,
      });
    } catch (error) {
      // Dos cierres concurrentes compiten por (establishment_id, date): el
      // perdedor debe ver el mismo 409 que un reintento secuencial.
      if (isUniqueViolation(error)) throw dayAlreadyClosed(localDate);
      throw error;
    }

    this.audit('day.closed', {
      actorId,
      establishmentId,
      date: localDate,
      bookingsCount: result.snapshot.bookingsCount,
      noShowCount: result.snapshot.noShowCount,
      cancelledCount: result.snapshot.cancelledCount,
      totalMinor: result.snapshot.totalMinor.toString(),
      spaces: result.snapshot.spaces.length,
      shiftsCount: result.shifts.shiftsCount,
      shiftsTotalMinor: result.shifts.shiftsTotalMinor.toString(),
      openShiftsCount: result.shifts.openShiftsCount,
      reclose: !result.created,
    });

    return {
      dayClose: toDayCloseResponse(result.row),
      created: result.created,
    };
  }

  async getByDate(
    establishmentId: string,
    date: string,
  ): Promise<DayCloseResponse> {
    const localDate = requireDateOnly(date, 'date');

    const row = await this.prisma.dayClose.findUnique({
      where: {
        establishmentId_date: {
          establishmentId,
          date: dateOnlyToUtc(localDate),
        },
      },
      include: { spaceTotals: true },
    });

    if (!row) throw dayCloseNotFound();

    return toDayCloseResponse(row);
  }

  async list(
    establishmentId: string,
    query: ListDayClosesQueryDto,
  ): Promise<DayCloseResponse[]> {
    const from = requireDateOnly(query.from, 'from');
    const to = requireDateOnly(query.to, 'to');
    const fromUtc = dateOnlyToUtc(from);
    const toUtc = dateOnlyToUtc(to);

    if (toUtc.getTime() < fromUtc.getTime()) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'from debe ser anterior o igual a to.',
        [{ field: 'to', constraints: ['isAfterFrom'] }],
      );
    }

    const days =
      Math.round((toUtc.getTime() - fromUtc.getTime()) / 86_400_000) + 1;

    if (days > DAY_CLOSE_MAX_RANGE_DAYS) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `El rango máximo de consulta es de ${DAY_CLOSE_MAX_RANGE_DAYS} días.`,
        [{ field: 'to', constraints: ['maxRangeDays'] }],
      );
    }

    const rows = await this.prisma.dayClose.findMany({
      where: {
        establishmentId,
        date: { gte: fromUtc, lte: toUtc },
      },
      include: { spaceTotals: true },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    });

    return rows.map(toDayCloseResponse);
  }

  /**
   * Reapertura: solo dueño o plataforma (el permiso `establishment:update`
   * vive en Cerbos). Reabrir un día ya reabierto es 409 y no reescribe la
   * auditoría anterior.
   */
  async reopen(
    actorId: string,
    establishmentId: string,
    date: string,
  ): Promise<DayCloseResponse> {
    const localDate = requireDateOnly(date, 'date');
    const dateValue = dateOnlyToUtc(localDate);

    const existing = await this.prisma.dayClose.findUnique({
      where: {
        establishmentId_date: { establishmentId, date: dateValue },
      },
      select: {
        id: true,
        reopenedAt: true,
        bookingsCount: true,
        noShowCount: true,
        cancelledCount: true,
        totalMinor: true,
      },
    });

    if (!existing) throw dayCloseNotFound();
    if (existing.reopenedAt !== null) throw dayAlreadyReopened(localDate);

    const changed = await this.prisma.dayClose.updateMany({
      where: { id: existing.id, reopenedAt: null },
      data: { reopenedAt: new Date(), reopenedByUserId: actorId },
    });

    // Otra petición reabrió primero: el estado final es el mismo 409.
    if (changed.count === 0) throw dayAlreadyReopened(localDate);

    const row = await this.prisma.dayClose.findUniqueOrThrow({
      where: { id: existing.id },
      include: { spaceTotals: true },
    });

    this.audit('day.reopened', {
      actorId,
      establishmentId,
      date: localDate,
      bookingsCount: existing.bookingsCount,
      noShowCount: existing.noShowCount,
      cancelledCount: existing.cancelledCount,
      totalMinor: existing.totalMinor.toString(),
    });

    return toDayCloseResponse(row);
  }

  private async loadEstablishment(
    establishmentId: string,
  ): Promise<{ name: string; timezone: string; currency: string }> {
    const establishment = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: { name: true, timezone: true, currency: true },
    });

    if (!establishment) {
      throw new AppError(
        404,
        'ESTABLISHMENT_NOT_FOUND',
        'El establecimiento no existe.',
      );
    }

    return establishment;
  }

  private async persistDayClose(
    input: PersistDayCloseInput,
  ): Promise<PersistedDayClose> {
    const { actorId, establishmentId, localDate, establishment } = input;

    return this.prisma.$transaction(async (tx) => {
      // Mismo lock que abrir/cerrar/reabrir turnos: el agregado de turnos que
      // se guarda corresponde al estado que esta transacción confirma.
      await lockEstablishmentDay(tx, establishmentId, localDate);

      const existing = await tx.dayClose.findUnique({
        where: {
          establishmentId_date: {
            establishmentId,
            date: dateOnlyToUtc(localDate),
          },
        },
        select: { id: true, reopenedAt: true },
      });

      if (existing && existing.reopenedAt === null) {
        throw dayAlreadyClosed(localDate);
      }

      const { snapshot, shifts } = await readDayAggregate(tx, input);

      // La comprobación se hace con el agregado leído dentro del lock: un turno
      // abierto mientras se cerraba el día no puede quedar fuera del control.
      if (shifts.openShiftsCount > 0 && !input.overrideOpenShifts) {
        throw dayHasOpenShifts(shifts.openShiftsCount);
      }

      const measured = {
        ...dayCloseTotals(snapshot, shifts),
        closedAt: input.closedAt,
        closedByUserId: actorId,
        currency: establishment.currency,
      };
      const spaceTotals = listSpaceTotals(snapshot);

      const row = existing
        ? await replaceDayClose(tx, existing.id, measured, spaceTotals)
        : await tx.dayClose.create({
            data: {
              establishmentId,
              date: dateOnlyToUtc(localDate),
              ...measured,
              spaceTotals: { create: spaceTotals },
            },
            include: { spaceTotals: true },
          });

      // El aviso al Dueño y su push se escriben en esta misma transacción: si
      // fallan, el cierre no se confirma y la petición puede reintentarse.
      await this.notices.notifyDayClosed(
        dayClosedNoticeInput(input, row.id, snapshot),
        tx,
      );

      return { row, created: existing === null, snapshot, shifts };
    });
  }

  /**
   * El override de turnos abiertos es una capacidad de dueño/plataforma.
   * `day:close` lo comparten staff y dueño, así que la comprobación extra va
   * contra el mismo PDP con `establishment:update`.
   */
  private async assertOverrideAllowed(
    actorId: string,
    establishmentId: string,
  ): Promise<void> {
    if (!this.permissions || !this.authorization) {
      throw new AppError(
        403,
        'SHIFT_OVERRIDE_FORBIDDEN',
        'Solo el dueño puede cerrar el día con turnos abiertos.',
      );
    }

    const principal = await this.permissions.resolve(actorId, establishmentId);
    const allowed = await this.authorization.can(
      principal,
      'establishment',
      'update',
      { establishmentId },
    );

    if (!allowed) {
      throw new AppError(
        403,
        'SHIFT_OVERRIDE_FORBIDDEN',
        'Solo el dueño puede cerrar el día con turnos abiertos.',
      );
    }
  }

  private audit(event: string, fields: Record<string, unknown>): void {
    this.logger.raw.info(
      {
        event,
        ...fields,
        decision: 'allow',
      },
      event,
    );
  }
}

async function readDayAggregate(
  tx: Prisma.TransactionClient,
  input: PersistDayCloseInput,
): Promise<{ snapshot: DaySnapshot; shifts: DayShiftAggregate }> {
  const rows = await tx.booking.findMany({
    where: {
      establishmentId: input.establishmentId,
      startsAt: { gte: input.bounds.start, lt: input.bounds.end },
    },
    select: { spaceId: true, status: true, totalMinor: true },
  });
  const shifts = await summarizeDayShifts(
    tx,
    input.establishmentId,
    input.localDate,
  );

  return { snapshot: summarizeDayBookings(rows), shifts };
}

/** Totales medidos del día; los escriben el alta y el recálculo del cierre. */
function dayCloseTotals(snapshot: DaySnapshot, shifts: DayShiftAggregate) {
  return {
    bookingsCount: snapshot.bookingsCount,
    noShowCount: snapshot.noShowCount,
    cancelledCount: snapshot.cancelledCount,
    totalMinor: snapshot.totalMinor,
    shiftsCount: shifts.shiftsCount,
    shiftsTotalMinor: shifts.shiftsTotalMinor,
    shiftAdjustmentsMinor: shifts.shiftAdjustmentsMinor,
    openShiftsCount: shifts.openShiftsCount,
  };
}

function listSpaceTotals(snapshot: DaySnapshot) {
  return snapshot.spaces.map((space) => ({
    spaceId: space.spaceId,
    bookingsCount: space.bookingsCount,
    noShowCount: space.noShowCount,
    totalMinor: space.totalMinor,
  }));
}

function dayClosedNoticeInput(
  input: PersistDayCloseInput,
  dayCloseId: string,
  snapshot: DaySnapshot,
): DayClosedNoticeInput {
  return {
    dayCloseId,
    establishmentId: input.establishmentId,
    establishmentName: input.establishment.name,
    date: input.localDate,
    bookingsCount: snapshot.bookingsCount,
    noShowCount: snapshot.noShowCount,
    cancelledCount: snapshot.cancelledCount,
    totalMinor: snapshot.totalMinor,
    currency: input.establishment.currency,
    spaceTotals: snapshot.spaces,
  };
}

/** Recalcula la foto de un día reabierto sobre el mismo registro. */
async function replaceDayClose(
  tx: Prisma.TransactionClient,
  dayCloseId: string,
  data: Prisma.DayCloseUncheckedUpdateInput,
  spaceTotals: ReturnType<typeof listSpaceTotals>,
): Promise<DayCloseWithTotals> {
  await tx.dayCloseSpaceTotal.deleteMany({ where: { dayCloseId } });

  return tx.dayClose.update({
    where: { id: dayCloseId },
    data: {
      ...data,
      reopenedAt: null,
      reopenedByUserId: null,
      spaceTotals: { create: spaceTotals },
    },
    include: { spaceTotals: true },
  });
}

function localDayBounds(
  date: string,
  timezone: string,
): { start: Date; end: Date } {
  return {
    start: wallClockToUtc(date, 0, timezone).instant,
    end: wallClockToUtc(date, 1440, timezone).instant,
  };
}

function dateOnlyToUtc(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

function formatDateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function requireDateOnly(value: string, field: string): string {
  if (typeof value !== 'string' || !isValidDateOnly(value)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${field} debe ser una fecha YYYY-MM-DD válida.`,
      [{ field, constraints: ['isDateOnly'] }],
    );
  }

  return value;
}

function toDayCloseResponse(row: DayCloseWithTotals): DayCloseResponse {
  return {
    id: row.id,
    establishmentId: row.establishmentId,
    date: formatDateOnly(row.date),
    closedAt: row.closedAt.toISOString(),
    closedByUserId: row.closedByUserId,
    reopenedAt: row.reopenedAt ? row.reopenedAt.toISOString() : null,
    reopenedByUserId: row.reopenedByUserId,
    bookingsCount: row.bookingsCount,
    noShowCount: row.noShowCount,
    cancelledCount: row.cancelledCount,
    totalMinor: row.totalMinor.toString(),
    shiftsCount: row.shiftsCount,
    shiftsTotalMinor: row.shiftsTotalMinor.toString(),
    shiftAdjustmentsMinor: row.shiftAdjustmentsMinor.toString(),
    openShiftsCount: row.openShiftsCount,
    currency: row.currency,
    spaceTotals: [...row.spaceTotals]
      .sort((a, b) => a.spaceId.localeCompare(b.spaceId))
      .map((total) => ({
        spaceId: total.spaceId,
        bookingsCount: total.bookingsCount,
        noShowCount: total.noShowCount,
        totalMinor: total.totalMinor.toString(),
      })),
  };
}

function dayHasOpenShifts(openShiftsCount: number): AppError {
  return new AppError(
    409,
    'DAY_HAS_OPEN_SHIFTS',
    `Hay ${openShiftsCount} turno(s) abierto(s); ciérralos o usa el override del dueño.`,
  );
}

function dayAlreadyClosed(localDate: string): AppError {
  return new AppError(
    409,
    'DAY_ALREADY_CLOSED',
    `El día ${localDate} ya está cerrado.`,
  );
}

function dayAlreadyReopened(localDate: string): AppError {
  return new AppError(
    409,
    'DAY_ALREADY_REOPENED',
    `El día ${localDate} ya está reabierto.`,
  );
}

function dayCloseNotFound(): AppError {
  return new AppError(
    404,
    'DAY_CLOSE_NOT_FOUND',
    'No hay un cierre para esa fecha.',
  );
}
