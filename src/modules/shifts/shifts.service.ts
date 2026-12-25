import { createHash, randomUUID } from 'node:crypto';
import { normalizeIdempotencyKey } from '@/common/http/idempotency-key';
import {
  AUTHORIZATION_SERVICE,
  AUTHZ_PERMISSION_RESOLVER,
  type AuthorizationService,
  type PermissionResolver,
} from '@/common/authz/authorization.types';
import { Inject, Injectable } from '@nestjs/common';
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
  isCashCount,
  CreateShiftDto,
  CreateShiftWithdrawalDto,
  ListShiftsQueryDto,
  ReassignShiftDto,
  ReopenShiftDto,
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
  type ShiftBookingRow,
} from './shift-snapshot';
import {
  cashAdjustmentsMinor,
  cashDifferenceMinor,
  cashSalesMinor,
  requireCashRange,
  storedCashBalances,
  shiftCashSummary,
  withdrawalsTotalMinor,
} from './shift-cash';

const shiftInclude = {
  closes: {
    orderBy: { closedAt: 'desc' },
    include: { paymentTotals: true, adjustments: true },
  },
  withdrawals: { orderBy: { withdrawnAt: 'asc' } },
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
  openingCashMinor: string;
  cashSalesMinor: string;
  withdrawalsTotalMinor: string;
  refundsTotalMinor: string;
  shiftTotalMinor: string;
  profitMinor: string;
  expectedCashMinor: string;
  verifiedOpeningCashMinor: string | null;
  cashCountId: string | null;
  declaredCashMinor: string | null;
  declaredAt: string | null;
  countedCashMinor: string | null;
  cashDifferenceMinor: string | null;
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

export interface ShiftWithdrawalResponse {
  openingVersion: number;
  id: string;
  amountMinor: string;
  withdrawnAt: string;
  recordedByUserId: string;
  withdrawnByUserId: string | null;
  withdrawnByName: string | null;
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
  openingVersion: number;
  pendingCashCountId: string | null;
  openedAt: string;
  openedByUserId: string;
  closedAt: string | null;
  closedByUserId: string | null;
  openingCashMinor: string;
  withdrawals: ShiftWithdrawalResponse[];
  withdrawalsTotalMinor: string;
  cashSalesMinor: string;
  refundsTotalMinor: string;
  salesTotalMinor: string;
  shiftTotalMinor: string;
  profitMinor: string;
  expectedCashMinor: string;
  closes: ShiftCloseResponse[];
}

@Injectable()
export class ShiftsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: AppLogger,
    @Inject(AUTHZ_PERMISSION_RESOLVER) private readonly permissions: PermissionResolver,
    @Inject(AUTHORIZATION_SERVICE) private readonly authorization: AuthorizationService,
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
    const establishment = await requireEstablishment(this.prisma, establishmentId);
    await requireActiveResponsible(
      this.prisma,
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
      const { row, presented } = await this.prisma.$transaction(async (tx) => {
        // Mismo lock que el cierre diario: la foto del día no puede leer los
        // turnos a mitad de un alta.
        await lockEstablishmentDay(tx, establishmentId, dto.date);

        const created = await tx.shift.create({
          data: {
            establishmentId,
            date: new Date(`${dto.date}T00:00:00.000Z`),
            startsAt: window.startsAt,
            endsAt: window.endsAt,
            responsibleUserId: dto.responsibleUserId,
            openedAt: new Date(),
            openedByUserId: actor.userId,
            openingCashMinor: BigInt(dto.openingCashMinor ?? 0),
          },
          include: shiftInclude,
        });

        // La respuesta se arma dentro de la transacción: si la consulta de
        // presentación falla, el alta también se revierte.
        const [shift] = await presentShifts(tx, establishmentId, [created]);
        return { row: created, presented: shift };
      });

      this.audit('shift.opened', {
        actorId: actor.userId,
        establishmentId,
        shiftId: row.id,
        responsibleUserId: row.responsibleUserId,
        startsAt: row.startsAt.toISOString(),
        endsAt: row.endsAt.toISOString(),
      });

      return presented;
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

    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.shift.findMany({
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

      return presentShifts(tx, establishmentId, rows);
    }, shiftReadOptions);
  }

  async get(
    establishmentId: string,
    shiftId: string,
  ): Promise<ShiftResponse> {
    return this.prisma.$transaction(
      (tx) => loadPresentedShift(tx, establishmentId, shiftId),
      shiftReadOptions,
    );
  }

  async listWithdrawals(
    establishmentId: string,
    shiftId: string,
  ): Promise<ShiftWithdrawalResponse[]> {
    const shift = await this.get(establishmentId, shiftId);
    return shift.withdrawals;
  }

  async createWithdrawal(
    actor: AuthenticatedPrincipal,
    establishmentId: string,
    shiftId: string,
    dto: CreateShiftWithdrawalDto,
    key: string,
  ): Promise<ShiftWithdrawalResponse> {
    const idempotencyKey = normalizeIdempotencyKey(key);
    if (!idempotencyKey) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Idempotency-Key es obligatoria para registrar retiros.');
    }
    const principal = await this.permissions.resolve(actor.userId, establishmentId);
    const allowed = await this.authorization.can(
      principal, 'establishment', 'update', { establishmentId },
    );
    if (!allowed) {
      throw new AppError(403, 'SHIFT_WITHDRAWAL_FORBIDDEN', 'El retiro requiere autorización del dueño.');
    }
    const { row, replay } = await this.prisma.$transaction((tx) =>
      recordWithdrawal(tx, actor, establishmentId, shiftId, dto, idempotencyKey),
    );
    if (replay) return toWithdrawalResponse(row);

    this.audit('shift.withdrawal', {
      actorId: actor.userId,
      establishmentId,
      shiftId,
      withdrawalId: row.id,
      amountMinor: row.amountMinor.toString(),
    });

    return toWithdrawalResponse(row);
  }

  /**
   * Cierra el turno y congela la foto. La transición se hace con un
   * `updateMany` condicionado por `status = open`: dos cierres concurrentes no
   * pueden crear dos fotos, y el perdedor recibe el mismo 409.
   *
   * Todo ocurre bajo el lock del día local (el mismo que usa el cierre diario)
   * y se bloquean las reservas antes de confirmar el responsable vigente.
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
    if (dto.openingVersion !== shift.openingVersion) throw openingChanged();
    validateCashCount(dto.countedCashMinor);

    const cashCountId = dto.cashCountId?.toLowerCase() ?? null;
    if ((shift.cashCountId ?? null) !== cashCountId) throw countChanged();
    const localDate = formatDateOnly(shift.date);
    const adjustments = closeAdjustments(dto);
    const principal = await this.permissions.resolve(actor.userId, establishmentId);
    const canManageCash = await this.authorization.can(
      principal, 'establishment', 'update', { establishmentId },
    );
    if (adjustments.length && !canManageCash) {
      throw new AppError(403, 'SHIFT_ADJUSTMENTS_FORBIDDEN', 'Solo el dueño puede cerrar con ajustes.');
    }
    const closedAt = new Date();
    let closed: ClosedShiftSnapshot;
    let presented: ShiftResponse;

    try {
      ({ closed, presented } = await this.prisma.$transaction(async (tx) => {
        const snapshot = await closeShiftInTransaction(tx, {
          actor,
          establishmentId,
          shiftId,
          shift,
          adjustments,
          canManageCash,
          cashCountId,
          openingVersion: dto.openingVersion,
          withdrawalsTotalMinor: dto.withdrawalsTotalMinor,
          cashSalesMinor: dto.cashSalesMinor,
          countedCashMinor: BigInt(dto.countedCashMinor),
          closedAt,
          localDate,
        });
        // La respuesta se construye antes del commit para no devolver error
        // después de haber cerrado el turno.
        const shiftResponse = await loadPresentedShift(
          tx,
          establishmentId,
          shiftId,
        );
        return { closed: snapshot, presented: shiftResponse };
      }));
    } catch (error) {
      if (error instanceof AppError) throw error;
      rethrowShiftOverlap(error);
    }

    this.audit(canManageCash ? 'shift.closed' : 'shift.count_declared', {
      actorId: actor.userId,
      establishmentId,
      shiftId,
      responsibleUserId: closed.responsibleUserId,
      bookingsCount: closed.snapshot.bookingsCount,
      cancelledCount: closed.snapshot.cancelledCount,
      totalMinor: closed.snapshot.totalMinor.toString(),
      adjustments: adjustments.length,
    });

    return presented;
  }

  /**
   * Reabre un turno cerrado. La foto anterior no se toca: se marca con
   * `reopenedAt` y el siguiente cierre inserta una fila nueva.
   */
  async reopen(
    actor: AuthenticatedPrincipal,
    establishmentId: string,
    shiftId: string,
    dto: ReopenShiftDto,
  ): Promise<ShiftResponse> {
    const shift = await this.prisma.shift.findFirst({
      where: { id: shiftId, establishmentId },
      select: { id: true, status: true, date: true },
    });

    if (!shift) throw shiftNotFound();
    if (shift.status === ShiftStatus.open) throw shiftAlreadyOpen();

    const localDate = formatDateOnly(shift.date);
    let presented: ShiftResponse;

    try {
      presented = await this.prisma.$transaction(async (tx) => {
        // Reabrir devuelve el turno al agregado del día: se serializa con el
        // cierre diario para que la foto no cuente una franja ya reabierta.
        await lockEstablishmentDay(tx, establishmentId, localDate);

        await reopenShiftInTransaction(tx, establishmentId, shiftId, actor.userId, dto);
        return loadPresentedShift(tx, establishmentId, shiftId);
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      rethrowShiftOverlap(error);
    }

    this.audit('shift.reopened', {
      closeId: dto.closeId.toLowerCase(),
      actorId: actor.userId,
      establishmentId,
      shiftId,
    });

    return presented;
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
      select: { id: true, status: true, openingVersion: true, responsibleUserId: true },
    });

    if (!shift) throw shiftNotFound();
    if (shift.status !== ShiftStatus.open) {
      throw new AppError(
        409,
        'SHIFT_NOT_OPEN',
        'Solo se reasigna el responsable de un turno abierto.',
      );
    }

    if (dto.openingVersion !== shift.openingVersion) throw openingChanged();
    if (dto.responsibleUserId.toLowerCase() === shift.responsibleUserId.toLowerCase()) {
      throw new AppError(409, 'SHIFT_RESPONSIBLE_UNCHANGED', 'La persona seleccionada ya es responsable del turno.');
    }
    await requireActiveResponsible(
      this.prisma,
      dto.responsibleUserId,
      establishmentId,
    );

    let presented: ShiftResponse;

    try {
      presented = await this.prisma.$transaction(async (tx) => {
        const changed = await tx.shift.updateMany({
          where: {
            id: shiftId,
            establishmentId,
            status: ShiftStatus.open,
            openingVersion: dto.openingVersion,
            responsibleUserId: shift.responsibleUserId,
          },
          data: { ...clearCount, openingVersion: { increment: 1 }, responsibleUserId: dto.responsibleUserId },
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

        return loadPresentedShift(tx, establishmentId, shiftId);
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

    return presented;
  }

  private audit(event: string, fields: Record<string, unknown>): void {
    this.logger.raw.info({ event, ...fields, decision: 'allow' }, event);
  }
}

async function requireEstablishment(
  prisma: PrismaService,
  establishmentId: string,
): Promise<{ timezone: string }> {
  const establishment = await prisma.establishment.findUnique({
    where: { id: establishmentId },
    select: { timezone: true },
  });

  if (!establishment) throw establishmentNotFound();

  return establishment;
}

async function reopenShiftInTransaction(
  tx: Prisma.TransactionClient,
  establishmentId: string,
  shiftId: string,
  actorId: string,
  dto: ReopenShiftDto,
): Promise<void> {
  const latest = await tx.shiftClose.findFirst({
    where: { shiftId, establishmentId, reopenedAt: null },
    orderBy: { closedAt: 'desc' },
    select: { id: true, countedCashMinor: true },
  });
  if (!latest) throw shiftCloseNotFound();
  if (latest.id !== dto.closeId.toLowerCase()) {
    throw new AppError(
      409,
      'SHIFT_CLOSE_CHANGED',
      'El cierre seleccionado ya no está vigente. Actualiza el turno antes de reabrir.',
    );
  }
  const verified = dto.verifiedOpeningCashMinor;
  if (latest.countedCashMinor === null && verified == null) {
    throw new AppError(409, 'SHIFT_HISTORICAL_CLOSE', 'Confirma el fondo inicial del turno histórico.');
  }
  if (latest.countedCashMinor !== null && verified !== undefined) {
    throw new AppError(400, 'VALIDATION_ERROR', 'El fondo registrado no se puede sustituir.');
  }
  const base = verified === undefined ? undefined : BigInt(verified);
  const changed = await tx.shift.updateMany({
    where: { id: shiftId, establishmentId, status: ShiftStatus.closed },
    data: {
      status: ShiftStatus.open,
      openingVersion: { increment: 1 },
      ...(base !== undefined && { openingCashMinor: base }),
      closedAt: null,
      closedByUserId: null,
    },
  });
  if (changed.count === 0) throw shiftAlreadyOpen();

  await tx.shiftClose.update({
    where: { id: latest.id },
    data: {
      reopenedAt: new Date(),
      reopenedByUserId: actorId,
      ...(base !== undefined && { verifiedOpeningCashMinor: base }),
    },
  });
}

function withdrawalHash(dto: CreateShiftWithdrawalDto, accountId: string | null) {
  return createHash('sha256')
    .update(JSON.stringify([dto.openingVersion, dto.amountMinor, accountId, dto.withdrawnByName?.trim() || null]))
    .digest('hex');
}

async function recordWithdrawal(
  tx: Prisma.TransactionClient,
  actor: AuthenticatedPrincipal,
  establishmentId: string,
  shiftId: string,
  dto: CreateShiftWithdrawalDto,
  idempotencyKey: string,
) {
  // El UPDATE del cierre toma este mismo bloqueo antes de sumar los retiros.
  const [shift] = await tx.$queryRaw<Array<{ status: ShiftStatus; openingVersion: number }>>`
    SELECT status::text AS status, opening_version AS "openingVersion" FROM shifts
    WHERE id = ${shiftId}::uuid AND establishment_id = ${establishmentId}::uuid
    FOR UPDATE
  `;
  if (!shift) throw shiftNotFound();

  // Consultar bajo el bloqueo y antes de validar el estado. Un retiro
  // confirmado sigue siendo recuperable si el turno ya se cerró.
  const accountId = dto.withdrawnByUserId?.toLowerCase() ?? null;
  const requestHash = withdrawalHash(dto, accountId);
  const prior = await tx.shiftWithdrawal.findUnique({
    where: {
      shiftId_recordedByUserId_idempotencyKey: {
        shiftId, recordedByUserId: actor.userId, idempotencyKey,
      },
    },
  });
  if (prior) {
    // Admitir también el reintento literal de un UUID guardado antes de normalizarlo.
    const legacyHash = dto.withdrawnByUserId && dto.withdrawnByUserId !== accountId
      ? withdrawalHash(dto, dto.withdrawnByUserId)
      : null;
    if (prior.requestHash !== requestHash && prior.requestHash !== legacyHash) {
      throw new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'La clave ya se usó con otros datos de retiro.');
    }
    return { row: prior, replay: true };
  }
  if (shift.status !== ShiftStatus.open) {
    throw new AppError(
      409,
      'SHIFT_NOT_OPEN',
      'Solo se registra un retiro en un turno abierto.',
    );
  }

  if (dto.openingVersion !== shift.openingVersion) throw openingChanged();

  const name = dto.withdrawnByName?.trim() || null;
  if (!accountId && !name) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Indica quién retiró el dinero: una cuenta de la sede o un nombre.',
      [{ field: 'withdrawnByName', constraints: ['required'] }],
    );
  }

  const withdrawnByName = accountId
    ? await withdrawalAccountName(tx, accountId, establishmentId)
    : name;

  // El bloqueo FOR UPDATE del turno serializa la suma y la inserción.
  // El retiro acumulado se persiste en BIGINT y la diferencia en NUMERIC.
  const { _sum } = await tx.shiftWithdrawal.aggregate({
    where: { shiftId, establishmentId },
    _sum: { amountMinor: true },
  });
  const limit = 2n ** 63n - 1n;
  if ((_sum.amountMinor ?? 0n) + BigInt(dto.amountMinor) > limit) {
    throw new AppError(
      409,
      'SHIFT_WITHDRAWAL_LIMIT',
      'El retiro excede el límite acumulado de caja.',
    );
  }

  await tx.shift.updateMany({
    where: { id: shiftId, establishmentId, cashCountId: { not: null } },
    data: clearCount,
  });
  const row = await tx.shiftWithdrawal.create({
    data: {
      idempotencyKey,
      openingVersion: dto.openingVersion,
      requestHash,
      shiftId,
      establishmentId,
      amountMinor: BigInt(dto.amountMinor),
      recordedByUserId: actor.userId,
      withdrawnByUserId: accountId,
      withdrawnByName,
    },
  });
  return { row, replay: false };
}

async function withdrawalAccountName(
  tx: Prisma.TransactionClient,
  userId: string,
  establishmentId: string,
): Promise<string> {
  const membership = await tx.membership.findUnique({
    where: { userId_establishmentId: { userId, establishmentId } },
    select: {
      status: true,
      user: {
        select: {
          profile: {
            select: { displayName: true, firstName: true, lastName: true },
          },
        },
      },
    },
  });
  if (membership?.status !== MembershipStatus.active) throw responsibleNotAuthorized();

  // Guardar la identidad al retirar, incluso si luego se elimina la cuenta.
  const profile = membership.user.profile;
  return (
    profile?.displayName?.trim() ||
    [profile?.firstName, profile?.lastName].filter(Boolean).join(' ').trim() ||
    'Cuenta ' + userId
  );
}

async function requireActiveResponsible(
  prisma: PrismaService,
  userId: string,
  establishmentId: string,
): Promise<void> {
  const membership = await prisma.membership.findUnique({
    where: { userId_establishmentId: { userId, establishmentId } },
    select: { status: true },
  });

  if (!membership || membership.status !== MembershipStatus.active) {
    throw responsibleNotAuthorized();
  }
}

// Las reservas, los retiros y la cabecera deben corresponder al mismo instante.
const shiftReadOptions = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };

async function loadPresentedShift(
  prisma: Prisma.TransactionClient,
  establishmentId: string,
  shiftId: string,
): Promise<ShiftResponse> {
  const row = await prisma.shift.findFirst({
    where: { id: shiftId, establishmentId },
    include: shiftInclude,
  });

  if (!row) throw shiftNotFound();

  const [presented] = await presentShifts(prisma, establishmentId, [row]);
  return presented;
}

async function presentShifts(
  prisma: Prisma.TransactionClient,
  establishmentId: string,
  rows: ShiftWithCloses[],
): Promise<ShiftResponse[]> {
  if (rows.length === 0) return [];

  const starts = rows.map((row) => row.startsAt.getTime());
  const ends = rows.map((row) => row.endsAt.getTime());
  const bookings = await prisma.booking.findMany({
    where: {
      establishmentId,
      startsAt: { gte: new Date(Math.min(...starts)) },
      endsAt: { lte: new Date(Math.max(...ends)) },
    },
    select: {
      status: true,
      totalMinor: true,
      paymentMethod: true,
      startsAt: true,
      endsAt: true,
    },
  });

  return rows.map((row) => toShiftResponse(row, bookings));
}

/** Ajustes de cierre con el importe ya convertido a `bigint`. */
function closeAdjustments(dto: CloseShiftDto) {
  return (dto.adjustments ?? []).map((adjustment) => ({
    paymentMethod: adjustment.paymentMethod,
    amountMinor: BigInt(adjustment.amountMinor),
    reason: adjustment.reason,
  }));
}

function openingChanged(): AppError {
  return new AppError(
    409,
    'SHIFT_OPENING_CHANGED',
    'Cambió la apertura, el responsable o el efectivo de las reservas. Actualiza el turno y vuelve a contar el efectivo.',
  );
}

/** Datos del cierre que no cambian dentro de la transacción. */
function validateCashCount(value: number | string) {
  if (!isCashCount(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'countedCashMinor debe ser un entero mayor o igual a 0.',
      [{ field: 'countedCashMinor', constraints: ['min'] }]);
  }
}

const clearCount = { cashCountId: null, declaredCashMinor: null, declaredAt: null };

function countChanged() {
  return new AppError(409, 'SHIFT_COUNT_CHANGED', 'La declaración cambió. Actualiza el turno y vuelve a contar.');
}

interface CloseShiftInput {
  cashCountId: string | null;
  actor: AuthenticatedPrincipal;
  establishmentId: string;
  shiftId: string;
  shift: {
    declaredCashMinor: bigint | null;
    declaredAt: Date | null;
    startsAt: Date;
    endsAt: Date;
    openingCashMinor: bigint;
    establishment: { currency: string };
  };
  adjustments: ReturnType<typeof closeAdjustments>;
  canManageCash: boolean;
  openingVersion: number;
  withdrawalsTotalMinor: string;
  cashSalesMinor: string;
  countedCashMinor: bigint;
  closedAt: Date;
  localDate: string;
}

/**
 * Cuerpo transaccional del cierre: lock del día, transición condicionada y
 * foto con el responsable vigente y las reservas protegidas hasta el commit.
 */
async function closeShiftInTransaction(
  tx: Prisma.TransactionClient,
  input: CloseShiftInput,
): Promise<ClosedShiftSnapshot> {
  const { actor, establishmentId, shiftId, shift, adjustments, closedAt } =
    input;

  // Serializa con el cierre diario y con abrir/reabrir el mismo día.
  await lockEstablishmentDay(tx, establishmentId, input.localDate);

  // Orden común con el trigger de cancelación: primero reservas y después turno.
  // La cancelación no puede modificar una reserva entre la lectura y el commit.
  const rows = await tx.$queryRaw<ShiftBookingRow[]>`
    SELECT status::text AS status, total_minor AS "totalMinor", payment_method::text AS "paymentMethod"
    FROM bookings
    WHERE establishment_id = ${establishmentId}::uuid
      AND starts_at >= ${shift.startsAt} AND ends_at <= ${shift.endsAt}
    ORDER BY id FOR SHARE
  `;

  const changed = await tx.shift.updateMany({
    where: { id: shiftId, establishmentId, status: ShiftStatus.open, openingVersion: input.openingVersion, cashCountId: input.cashCountId },
    data: input.canManageCash ? {
      ...clearCount,
      status: ShiftStatus.closed,
      closedAt,
      closedByUserId: actor.userId,
    } : { cashCountId: randomUUID(), declaredCashMinor: input.countedCashMinor, declaredAt: closedAt },
  });

  if (changed.count === 0) {
    const current = await tx.shift.findFirst({
      where: { id: shiftId, establishmentId },
      select: { openingVersion: true, status: true },
    });
    if (current && current.openingVersion !== input.openingVersion) {
      throw openingChanged();
    }
    if (current?.status === ShiftStatus.open) throw countChanged();
    throw shiftAlreadyClosed();
  }

  const snapshot = summarizeShiftBookings(rows);
  const withdrawals = await tx.shiftWithdrawal.findMany({
    where: { shiftId, establishmentId },
    select: { amountMinor: true },
  });
  const withdrawn = withdrawalsTotalMinor(withdrawals);
  const sales = cashSalesMinor(snapshot.paymentTotals);
  if (withdrawn.toString() !== input.withdrawalsTotalMinor || sales.toString() !== input.cashSalesMinor) {
    throw new AppError(409, 'SHIFT_CASH_CHANGED', 'Cambió la caja. Actualiza el turno y vuelve a contar.');
  }
  const cash = shiftCashSummary({
    openingCashMinor: shift.openingCashMinor,
    salesTotalMinor: snapshot.totalMinor,
    cashSalesMinor: sales,
    cashAdjustmentsMinor: cashAdjustmentsMinor(adjustments),
    withdrawalsTotalMinor: withdrawn,
  });
  const difference = cashDifferenceMinor(input.countedCashMinor, cash.expectedCashMinor);
  const adjustmentTotal = sumShiftAdjustments(adjustments);
  requireCashRange([
    snapshot.totalMinor, sales, withdrawn, adjustmentTotal,
    cash.shiftTotalMinor, cash.profitMinor,
    ...snapshot.paymentTotals.map((payment) => payment.totalMinor),
  ]);
  // Responsable vigente leído después de la transición: si se reasignó
  // mientras se cerraba, la foto guarda al del cierre.
  const responsibleUserId = await readCloseResponsible(tx, shiftId);
  // El UPDATE conserva el bloqueo del turno hasta confirmar la foto.
  if (!input.canManageCash && actor.userId !== responsibleUserId) {
    throw new AppError(403, 'SHIFT_NOT_RESPONSIBLE', 'Solo el responsable asignado puede declarar el efectivo de este turno.');
  }
  if (!input.canManageCash) return { snapshot, responsibleUserId };
  if (input.cashCountId && actor.userId === responsibleUserId) {
    throw new AppError(403, 'SHIFT_SELF_REVIEW_FORBIDDEN', 'Otra persona debe verificar la declaración.');
  }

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
      adjustmentsTotalMinor: adjustmentTotal,
      currency: shift.establishment.currency,
      openingCashMinor: shift.openingCashMinor,
      cashSalesMinor: sales,
      withdrawalsTotalMinor: withdrawn,
      refundsTotalMinor: 0n,
      shiftTotalMinor: cash.shiftTotalMinor,
      profitMinor: cash.profitMinor,
      ...storedCashBalances(cash.expectedCashMinor, difference),
      cashCountId: input.cashCountId,
      declaredCashMinor: shift.declaredCashMinor,
      declaredAt: shift.declaredAt,
      countedCashMinor: input.countedCashMinor,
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

function frozenExpected(row: ShiftWithCloses['closes'][number]): string {
  const expected = row.expectedCashWide ?? row.expectedCashMinor;
  if (expected == null) throw new Error('Cierre sin efectivo esperado');
  return expected.toString();
}

function toShiftResponse(
  row: ShiftWithCloses,
  bookings: readonly ShiftWindowBooking[],
): ShiftResponse {
  const withdrawals = row.withdrawals.map(toWithdrawalResponse);
  const withdrawn = withdrawalsTotalMinor(row.withdrawals);
  const latest = row.closes[0];
  const frozen = row.status === ShiftStatus.closed && latest && !latest.reopenedAt;
  const liveRows = bookings.filter(
    (booking) =>
      booking.startsAt >= row.startsAt && booking.endsAt <= row.endsAt,
  );
  const live = summarizeShiftBookings(liveRows);
  const sales = frozen ? latest.totalMinor : live.totalMinor;
  const cashSales = frozen ? latest.cashSalesMinor : cashSalesMinor(live.paymentTotals);
  const cash = shiftCashSummary({
    openingCashMinor: row.openingCashMinor,
    salesTotalMinor: sales,
    cashSalesMinor: cashSales,
    cashAdjustmentsMinor: frozen ? cashAdjustmentsMinor(latest.adjustments) : 0n,
    withdrawalsTotalMinor: frozen ? latest.withdrawalsTotalMinor : withdrawn,
  });

  return {
    id: row.id,
    establishmentId: row.establishmentId,
    date: formatDateOnly(row.date),
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    status: row.status,
    responsibleUserId: row.responsibleUserId,
    openingVersion: row.openingVersion,
    pendingCashCountId: row.cashCountId ?? null,
    openedAt: row.openedAt.toISOString(),
    openedByUserId: row.openedByUserId,
    closedAt: row.closedAt ? row.closedAt.toISOString() : null,
    closedByUserId: row.closedByUserId,
    openingCashMinor: row.openingCashMinor.toString(),
    withdrawals,
    withdrawalsTotalMinor: (frozen ? latest.withdrawalsTotalMinor : withdrawn).toString(),
    cashSalesMinor: cashSales.toString(),
    refundsTotalMinor: (frozen ? latest.refundsTotalMinor : 0n).toString(),
    salesTotalMinor: sales.toString(),
    shiftTotalMinor: (frozen ? latest.shiftTotalMinor : cash.shiftTotalMinor).toString(),
    profitMinor: (frozen ? latest.profitMinor : cash.profitMinor).toString(),
    expectedCashMinor: frozen ? frozenExpected(latest) : cash.expectedCashMinor.toString(),
    closes: row.closes.map(toShiftCloseResponse),
  };
}

interface ShiftWindowBooking extends ShiftBookingRow {
  startsAt: Date;
  endsAt: Date;
}

function toWithdrawalResponse(row: {
  openingVersion: number;
  id: string;
  amountMinor: bigint;
  withdrawnAt: Date;
  recordedByUserId: string;
  withdrawnByUserId: string | null;
  withdrawnByName: string | null;
}): ShiftWithdrawalResponse {
  return {
    id: row.id,
    amountMinor: row.amountMinor.toString(),
    openingVersion: row.openingVersion,
    withdrawnAt: row.withdrawnAt.toISOString(),
    recordedByUserId: row.recordedByUserId,
    withdrawnByUserId: row.withdrawnByUserId,
    withdrawnByName: row.withdrawnByName,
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
    openingCashMinor: row.openingCashMinor.toString(),
    cashSalesMinor: row.cashSalesMinor.toString(),
    withdrawalsTotalMinor: row.withdrawalsTotalMinor.toString(),
    refundsTotalMinor: row.refundsTotalMinor.toString(),
    shiftTotalMinor: row.shiftTotalMinor.toString(),
    profitMinor: row.profitMinor.toString(),
    expectedCashMinor: frozenExpected(row),
    verifiedOpeningCashMinor: row.verifiedOpeningCashMinor?.toString() ?? null,
    cashCountId: row.cashCountId ?? null,
    declaredCashMinor: row.declaredCashMinor?.toString() ?? null,
    declaredAt: row.declaredAt?.toISOString() ?? null,
    countedCashMinor: row.countedCashMinor?.toString() ?? null,
    cashDifferenceMinor: (row.cashDifferenceWide ?? row.cashDifferenceMinor)?.toString() ?? null,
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
