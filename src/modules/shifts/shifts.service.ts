import { Injectable } from '@nestjs/common';
import {
  MembershipStatus,
  Prisma,
  ShiftStatus,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { lockEstablishmentDay } from '@/common/db/advisory-lock';
import { AppLogger } from '@/common/logging/app-logger.service';
import { PrismaService } from '@/prisma/prisma.service';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import {
  CloseShiftDto,
  CreateShiftDto,
  ListShiftsQueryDto,
  ReassignShiftDto,
} from './dto/shift.dto';
import {
  establishmentNotFound,
  responsibleNotAuthorized,
  rethrowShiftOverlap,
  shiftAlreadyClosed,
  shiftAlreadyOpen,
  shiftCloseNotFound,
  shiftNotFound,
  shiftReassignConflict,
} from './shift-errors';
import {
  SHIFT_MAX_RANGE_DAYS,
  formatDateOnly,
  inclusiveDays,
  requireDateOnly,
  shiftWindow,
} from './shift-time';
import {
  summarizeShiftBookings,
  sumShiftAdjustments,
} from './shift-snapshot';

const shiftInclude = {
  closes: {
    orderBy: { closedAt: 'desc' },
    include: { paymentTotals: true, adjustments: true },
  },
} satisfies Prisma.ShiftInclude;

type ShiftWithCloses = Prisma.ShiftGetPayload<{
  include: typeof shiftInclude;
}>;

export interface ShiftCloseResponse {
  id: string;
  closedAt: string;
  closedByUserId: string;
  responsibleUserId: string;
  reopenedAt: string | null;
  reopenedByUserId: string | null;
  bookingsCount: number;
  noShowCount: number;
  cancelledCount: number;
  totalMinor: string;
  adjustmentsTotalMinor: string;
  currency: string;
  paymentTotals: Array<{
    paymentMethod: string;
    bookingsCount: number;
    totalMinor: string;
  }>;
  adjustments: Array<{
    paymentMethod: string;
    amountMinor: string;
    reason: string;
  }>;
}

/** Resultado interno del cierre: foto calculada y responsable congelado. */
export interface ClosedShiftSnapshot {
  snapshot: ReturnType<typeof summarizeShiftBookings>;
  responsibleUserId: string;
}

export interface ShiftResponse {
  id: string;
  establishmentId: string;
  date: string;
  startsAt: string;
  endsAt: string;
  status: ShiftStatus;
  responsibleUserId: string;
  openedAt: string;
  openedByUserId: string;
  closedAt: string | null;
  closedByUserId: string | null;
  closes: ShiftCloseResponse[];
}

@Injectable()
export class ShiftsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: AppLogger,
  ) {}

  /**
   * Abre un turno. El solape lo decide PostgreSQL (GiST): la API traduce la
   * violación a 409 sin comprobar antes, para no abrir una ventana de carrera.
   */
  async open(
    actor: AuthenticatedPrincipal,
    establishmentId: string,
    dto: CreateShiftDto,
  ): Promise<ShiftResponse> {
    const establishment = await this.requireEstablishment(establishmentId);
    await this.requireActiveResponsible(
      dto.responsibleUserId,
      establishmentId,
    );

    const window = shiftWindow(
      dto.date,
      dto.startTime,
      dto.endTime,
      establishment.timezone,
    );

    try {
      const row = await this.prisma.$transaction(async (tx) => {
        // Mismo lock que el cierre diario: la foto del día no puede leer los
        // turnos a mitad de un alta.
        await lockEstablishmentDay(tx, establishmentId, dto.date);

        return tx.shift.create({
          data: {
            establishmentId,
            date: new Date(`${dto.date}T00:00:00.000Z`),
            startsAt: window.startsAt,
            endsAt: window.endsAt,
            responsibleUserId: dto.responsibleUserId,
            openedAt: new Date(),
            openedByUserId: actor.userId,
          },
          include: shiftInclude,
        });
      });

      this.audit('shift.opened', {
        actorId: actor.userId,
        establishmentId,
        shiftId: row.id,
        responsibleUserId: row.responsibleUserId,
        startsAt: row.startsAt.toISOString(),
        endsAt: row.endsAt.toISOString(),
      });

      return toShiftResponse(row);
    } catch (error) {
      rethrowShiftOverlap(error);
    }
  }

  async list(
    establishmentId: string,
    query: ListShiftsQueryDto,
  ): Promise<ShiftResponse[]> {
    const from = requireDateOnly(query.from, 'from');
    const to = requireDateOnly(query.to, 'to');
    const days = inclusiveDays(from, to);

    if (days < 1) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'from debe ser anterior o igual a to.',
        [{ field: 'to', constraints: ['isAfterFrom'] }],
      );
    }

    if (days > SHIFT_MAX_RANGE_DAYS) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `El rango máximo de consulta es de ${SHIFT_MAX_RANGE_DAYS} días.`,
        [{ field: 'to', constraints: ['maxRangeDays'] }],
      );
    }

    const rows = await this.prisma.shift.findMany({
      where: {
        establishmentId,
        date: {
          gte: new Date(`${from}T00:00:00.000Z`),
          lte: new Date(`${to}T00:00:00.000Z`),
        },
      },
      include: shiftInclude,
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });

    return rows.map(toShiftResponse);
  }

  async get(
    establishmentId: string,
    shiftId: string,
  ): Promise<ShiftResponse> {
    const row = await this.prisma.shift.findFirst({
      where: { id: shiftId, establishmentId },
      include: shiftInclude,
    });

    if (!row) throw shiftNotFound();

    return toShiftResponse(row);
  }

  /**
   * Cierra el turno y congela la foto. La transición se hace con un
   * `updateMany` condicionado por `status = open`: dos cierres concurrentes no
   * pueden crear dos fotos, y el perdedor recibe el mismo 409.
   *
   * Todo ocurre bajo el lock del día local (el mismo que usa el cierre diario)
   * y la foto se lee después de la transición: el responsable que queda
   * congelado es el vigente en el cierre y las reservas contadas son las del
   * turno ya cerrado.
   */
  async close(
    actor: AuthenticatedPrincipal,
    establishmentId: string,
    shiftId: string,
    dto: CloseShiftDto,
  ): Promise<ShiftResponse> {
    const shift = await this.prisma.shift.findFirst({
      where: { id: shiftId, establishmentId },
      include: { establishment: { select: { currency: true } } },
    });

    if (!shift) throw shiftNotFound();
    if (shift.status === ShiftStatus.closed) throw shiftAlreadyClosed();

    const localDate = formatDateOnly(shift.date);
    const adjustments = closeAdjustments(dto);
    const closedAt = new Date();
    let closed: ClosedShiftSnapshot;

    try {
      closed = await this.prisma.$transaction((tx) =>
        closeShiftInTransaction(tx, {
          actor,
          establishmentId,
          shiftId,
          shift,
          adjustments,
          closedAt,
          localDate,
        }),
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      rethrowShiftOverlap(error);
    }

    this.audit('shift.closed', {
      actorId: actor.userId,
      establishmentId,
      shiftId,
      responsibleUserId: closed.responsibleUserId,
      bookingsCount: closed.snapshot.bookingsCount,
      cancelledCount: closed.snapshot.cancelledCount,
      totalMinor: closed.snapshot.totalMinor.toString(),
      adjustments: adjustments.length,
    });

    return this.get(establishmentId, shiftId);
  }

  /**
   * Reabre un turno cerrado. La foto anterior no se toca: se marca con
   * `reopenedAt` y el siguiente cierre inserta una fila nueva.
   */
  async reopen(
    actor: AuthenticatedPrincipal,
    establishmentId: string,
    shiftId: string,
  ): Promise<ShiftResponse> {
    const shift = await this.prisma.shift.findFirst({
      where: { id: shiftId, establishmentId },
      select: { id: true, status: true, date: true },
    });

    if (!shift) throw shiftNotFound();
    if (shift.status === ShiftStatus.open) throw shiftAlreadyOpen();

    const localDate = formatDateOnly(shift.date);

    try {
      await this.prisma.$transaction(async (tx) => {
        // Reabrir devuelve el turno al agregado del día: se serializa con el
        // cierre diario para que la foto no cuente una franja ya reabierta.
        await lockEstablishmentDay(tx, establishmentId, localDate);

        const changed = await tx.shift.updateMany({
          where: { id: shiftId, establishmentId, status: ShiftStatus.closed },
          data: {
            status: ShiftStatus.open,
            closedAt: null,
            closedByUserId: null,
          },
        });

        if (changed.count === 0) throw shiftAlreadyOpen();

        const latest = await tx.shiftClose.findFirst({
          where: { shiftId, establishmentId, reopenedAt: null },
          orderBy: { closedAt: 'desc' },
          select: { id: true },
        });

        if (!latest) throw shiftCloseNotFound();

        await tx.shiftClose.update({
          where: { id: latest.id },
          data: { reopenedAt: new Date(), reopenedByUserId: actor.userId },
        });
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      rethrowShiftOverlap(error);
    }

    this.audit('shift.reopened', {
      actorId: actor.userId,
      establishmentId,
      shiftId,
    });

    return this.get(establishmentId, shiftId);
  }

  /**
   * Reasigna el responsable de un turno abierto y deja el rastro persistente
   * con actor y valores anterior/nuevo. El nuevo responsable debe ser miembro
   * activo; el solape con otro turno suyo lo vuelve a decidir PostgreSQL.
   */
  async reassign(
    actor: AuthenticatedPrincipal,
    establishmentId: string,
    shiftId: string,
    dto: ReassignShiftDto,
  ): Promise<ShiftResponse> {
    const shift = await this.prisma.shift.findFirst({
      where: { id: shiftId, establishmentId },
      select: { id: true, status: true, responsibleUserId: true },
    });

    if (!shift) throw shiftNotFound();
    if (shift.status !== ShiftStatus.open) {
      throw new AppError(
        409,
        'SHIFT_NOT_OPEN',
        'Solo se reasigna el responsable de un turno abierto.',
      );
    }

    await this.requireActiveResponsible(dto.responsibleUserId, establishmentId);

    try {
      await this.prisma.$transaction(async (tx) => {
        const changed = await tx.shift.updateMany({
          where: {
            id: shiftId,
            establishmentId,
            status: ShiftStatus.open,
            responsibleUserId: shift.responsibleUserId,
          },
          data: { responsibleUserId: dto.responsibleUserId },
        });

        if (changed.count === 0) throw shiftReassignConflict();

        await tx.shiftResponsibleChange.create({
          data: {
            shiftId,
            establishmentId,
            previousUserId: shift.responsibleUserId,
            newUserId: dto.responsibleUserId,
            changedByUserId: actor.userId,
          },
        });
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      rethrowShiftOverlap(error);
    }

    this.audit('shift.responsible_reassigned', {
      actorId: actor.userId,
      establishmentId,
      shiftId,
      previousUserId: shift.responsibleUserId,
      newUserId: dto.responsibleUserId,
    });

    return this.get(establishmentId, shiftId);
  }

  private async requireEstablishment(
    establishmentId: string,
  ): Promise<{ timezone: string }> {
    const establishment = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: { timezone: true },
    });

    if (!establishment) throw establishmentNotFound();

    return establishment;
  }

  private async requireActiveResponsible(
    userId: string,
    establishmentId: string,
  ): Promise<void> {
    const membership = await this.prisma.membership.findUnique({
      where: { userId_establishmentId: { userId, establishmentId } },
      select: { status: true },
    });

    if (!membership || membership.status !== MembershipStatus.active) {
      throw responsibleNotAuthorized();
    }
  }

  private audit(event: string, fields: Record<string, unknown>): void {
    this.logger.raw.info({ event, ...fields, decision: 'allow' }, event);
  }
}

/** Ajustes de cierre con el importe ya convertido a `bigint`. */
function closeAdjustments(dto: CloseShiftDto) {
  return (dto.adjustments ?? []).map((adjustment) => ({
    paymentMethod: adjustment.paymentMethod,
    amountMinor: BigInt(adjustment.amountMinor),
    reason: adjustment.reason,
  }));
}

/** Datos del cierre que no cambian dentro de la transacción. */
interface CloseShiftInput {
  actor: AuthenticatedPrincipal;
  establishmentId: string;
  shiftId: string;
  shift: { startsAt: Date; endsAt: Date; establishment: { currency: string } };
  adjustments: ReturnType<typeof closeAdjustments>;
  closedAt: Date;
  localDate: string;
}

/**
 * Cuerpo transaccional del cierre: lock del día, transición condicionada y
 * foto con el responsable vigente. La foto se lee después de la transición,
 * así lo que queda congelado es el estado que se confirma.
 */
async function closeShiftInTransaction(
  tx: Prisma.TransactionClient,
  input: CloseShiftInput,
): Promise<ClosedShiftSnapshot> {
  const { actor, establishmentId, shiftId, shift, adjustments, closedAt } =
    input;

  // Serializa con el cierre diario y con abrir/reabrir el mismo día.
  await lockEstablishmentDay(tx, establishmentId, input.localDate);

  const changed = await tx.shift.updateMany({
    where: { id: shiftId, establishmentId, status: ShiftStatus.open },
    data: {
      status: ShiftStatus.closed,
      closedAt,
      closedByUserId: actor.userId,
    },
  });

  if (changed.count === 0) throw shiftAlreadyClosed();

  const rows = await tx.booking.findMany({
    where: {
      establishmentId,
      startsAt: { gte: shift.startsAt },
      endsAt: { lte: shift.endsAt },
    },
    select: { status: true, totalMinor: true, paymentMethod: true },
  });

  const snapshot = summarizeShiftBookings(rows);
  // Responsable vigente leído después de la transición: si se reasignó
  // mientras se cerraba, la foto guarda al del cierre.
  const responsibleUserId = await readCloseResponsible(tx, shiftId);

  await tx.shiftClose.create({
    data: {
      shiftId,
      establishmentId,
      closedAt,
      closedByUserId: actor.userId,
      responsibleUserId,
      bookingsCount: snapshot.bookingsCount,
      noShowCount: snapshot.noShowCount,
      cancelledCount: snapshot.cancelledCount,
      totalMinor: snapshot.totalMinor,
      adjustmentsTotalMinor: sumShiftAdjustments(adjustments),
      currency: shift.establishment.currency,
      paymentTotals: { create: snapshot.paymentTotals },
      adjustments: { create: adjustments },
    },
  });

  return { snapshot, responsibleUserId };
}

/**
 * Responsable vigente del turno, leído dentro de la transacción de cierre: si
 * se reasignó mientras se cerraba, la foto guarda al que estaba vigente en el
 * cierre, no al de la primera consulta.
 */
async function readCloseResponsible(
  tx: Prisma.TransactionClient,
  shiftId: string,
): Promise<string> {
  const row = await tx.shift.findUnique({
    where: { id: shiftId },
    select: { responsibleUserId: true },
  });

  if (!row) throw shiftNotFound();

  return row.responsibleUserId;
}

function toShiftResponse(row: ShiftWithCloses): ShiftResponse {
  return {
    id: row.id,
    establishmentId: row.establishmentId,
    date: formatDateOnly(row.date),
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    status: row.status,
    responsibleUserId: row.responsibleUserId,
    openedAt: row.openedAt.toISOString(),
    openedByUserId: row.openedByUserId,
    closedAt: row.closedAt ? row.closedAt.toISOString() : null,
    closedByUserId: row.closedByUserId,
    closes: row.closes.map(toShiftCloseResponse),
  };
}

function toShiftCloseResponse(
  row: ShiftWithCloses['closes'][number],
): ShiftCloseResponse {
  return {
    id: row.id,
    closedAt: row.closedAt.toISOString(),
    closedByUserId: row.closedByUserId,
    responsibleUserId: row.responsibleUserId,
    reopenedAt: row.reopenedAt ? row.reopenedAt.toISOString() : null,
    reopenedByUserId: row.reopenedByUserId,
    bookingsCount: row.bookingsCount,
    noShowCount: row.noShowCount,
    cancelledCount: row.cancelledCount,
    totalMinor: row.totalMinor.toString(),
    adjustmentsTotalMinor: row.adjustmentsTotalMinor.toString(),
    currency: row.currency,
    paymentTotals: [...row.paymentTotals]
      .sort((a, b) => a.paymentMethod.localeCompare(b.paymentMethod))
      .map((total) => ({
        paymentMethod: total.paymentMethod,
        bookingsCount: total.bookingsCount,
        totalMinor: total.totalMinor.toString(),
      })),
    adjustments: [...row.adjustments]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((adjustment) => ({
        paymentMethod: adjustment.paymentMethod,
        amountMinor: adjustment.amountMinor.toString(),
        reason: adjustment.reason,
      })),
  };
}
