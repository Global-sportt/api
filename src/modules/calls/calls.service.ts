import { Injectable } from '@nestjs/common';
import { BookingStatus, CallStatus, Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import type { CreateCallDto } from './dto/create-call.dto';
import {
  CALL_SLOTS_MAX,
  CALL_SLOTS_MIN,
} from './dto/create-call.dto';
import {
  CALLS_LIST_DEFAULT_LIMIT,
  CALLS_LIST_MAX_LIMIT,
} from './dto/list-calls-query.dto';
import type { ListCallsQueryDto } from './dto/list-calls-query.dto';
import { decodeCallsListCursor, encodeCallsListCursor } from './calls-list-cursor';
import type {
  CallResponse,
  CallSummaryPageResponse,
  CallSummaryResponse,
} from './calls.types';

const CALL_SELECT = {
  id: true,
  establishmentId: true,
  bookingId: true,
  createdByUserId: true,
  description: true,
  slots: true,
  status: true,
  createdAt: true,
  participants: {
    select: { userId: true, joinedAt: true },
    orderBy: { joinedAt: 'asc' },
  },
} satisfies Prisma.CallSelect;

/**
 * Proyección del listado: conteo de adhesiones, nunca sus identidades.
 *
 * `createdByUserId` se selecciona para calcular `organizedByMe` y no se
 * serializa; `bookingId` no se selecciona siquiera.
 */
const CALL_SUMMARY_SELECT = {
  id: true,
  establishmentId: true,
  createdByUserId: true,
  description: true,
  slots: true,
  status: true,
  createdAt: true,
  _count: { select: { participants: true } },
} satisfies Prisma.CallSelect;

type CallRow = Prisma.CallGetPayload<{ select: typeof CALL_SELECT }>;
type CallSummaryRow = Prisma.CallGetPayload<{ select: typeof CALL_SUMMARY_SELECT }>;

/**
 * Convocatorias sobre reservas.
 *
 * Reglas de negocio:
 *
 * - Solo el jugador de la reserva la lanza, sobre una reserva propia y
 *   confirmada. La capacidad `convocatorias.lanzar` del plan de la sede ya la
 *   validó `PlanCapabilityGuard` antes del controlador.
 * - Una reserva tiene a lo sumo una convocatoria (`calls.booking_id` es único);
 *   el segundo intento responde 409 sin escribir.
 * - La convocatoria ve y comparte cualquier usuario autenticado, para que los
 *   demás jugadores puedan adherirse.
 * - Adherirse es idempotente en la negación: repetir la adhesión responde 409 y
 *   nunca duplica la fila (la PK compuesta también lo impide en la base).
 * - El sobrecupo en concurrencia se evita bloqueando la fila de `calls` con
 *   `SELECT … FOR UPDATE` y contando las adhesiones dentro de la misma
 *   transacción. Dos peticiones simultáneas por el último cupo: una entra, la
 *   otra ve el cupo lleno.
 */
@Injectable()
export class CallsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Lanza la convocatoria de una reserva propia.
   *
   * La reserva se bloquea (`FOR SHARE`) dentro de la transacción que crea la
   * convocatoria: una cancelación concurrente espera a que esto termine y, si
   * ya se canceló, la convocatoria no nace. La sede sale de la reserva, nunca
   * del cuerpo ni de la query.
   */
  async createForBooking(
    userId: string,
    bookingId: string,
    dto: CreateCallDto,
  ): Promise<CallResponse> {
    const { description, slots } = parseCallInput(dto);
    let createdId: string;

    try {
      createdId = await this.prisma.$transaction(async (tx) => {
        const booking = await lockPlayerBooking(tx, bookingId, userId);
        if (!booking) throw bookingNotFound();
        if (booking.status !== BookingStatus.confirmed) {
          throw bookingNotConfirmed();
        }

        const created = await tx.call.create({
          data: {
            establishmentId: booking.establishment_id,
            bookingId: booking.id,
            createdByUserId: userId,
            description,
            slots,
          },
          select: { id: true },
        });

        return created.id;
      });
    } catch (error: unknown) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new AppError(
          409,
          'CALL_ALREADY_EXISTS',
          'La reserva ya tiene una convocatoria.',
        );
      }

      throw error;
    }

    return this.get(createdId);
  }

  /** Detalle visible para cualquier usuario autenticado. */
  async get(callId: string): Promise<CallResponse> {
    const call = await this.prisma.call.findUnique({
      where: { id: callId },
      select: CALL_SELECT,
    });

    if (!call) {
      throw new AppError(
        404,
        'CALL_NOT_FOUND',
        'La convocatoria no existe.',
      );
    }

    return toCallResponse(call);
  }

  /**
   * Listado de convocatorias abiertas para el jugador autenticado.
   *
   * Solo `status = open` y reservas confirmadas: una convocatoria cerrada,
   * cancelada o cuya reserva ya no está vigente deja de aparecer aunque tenga
   * cupos. Los cupos ya llenos siguen listados (el cliente ve
   * `remainingSlots: 0` y no ofrece adherirse); filtrar por cupo exigiría
   * comparar un agregado en SQL y rompería la página por cursor.
   *
   * Sin datos personales: el retorno no lleva `createdByUserId`, `bookingId`
   * ni la identidad de los participantes. Las banderas `joinedByMe` y
   * `organizedByMe` se calculan para el solicitante con una sola consulta
   * sobre la página.
   */
  async listOpen(
    userId: string,
    query: ListCallsQueryDto,
  ): Promise<CallSummaryPageResponse> {
    const limit = clampCallsLimit(query.limit);
    const cursor = query.cursor ? decodeCallsListCursor(query.cursor) : undefined;

    const where: Prisma.CallWhereInput = {
      AND: [
        { status: CallStatus.open },
        { booking: { is: { status: BookingStatus.confirmed } } },
        ...(query.establishmentId
          ? [{ establishmentId: query.establishmentId }]
          : []),
        ...cursorFilters(cursor),
      ],
    };

    const rows = await this.prisma.call.findMany({
      where,
      select: CALL_SUMMARY_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const joined = await this.joinedCallIds(
      userId,
      page.map((row) => row.id),
    );
    const last = page[page.length - 1];

    return {
      items: page.map((row) => toCallSummaryResponse(row, joined, userId)),
      nextCursor:
        hasMore && last
          ? encodeCallsListCursor({
              createdAt: last.createdAt.toISOString(),
              id: last.id,
            })
          : null,
      hasMore,
    };
  }

  /** Ids de la página a los que el solicitante ya está adherido. */
  private async joinedCallIds(
    userId: string,
    callIds: string[],
  ): Promise<Set<string>> {
    if (callIds.length === 0) return new Set();

    const rows = await this.prisma.callParticipant.findMany({
      where: { userId, callId: { in: callIds } },
      select: { callId: true },
    });

    return new Set(rows.map((row) => row.callId));
  }

  /**
   * Adhesión con bloqueo de fila.
   *
   * La transacción bloquea la convocatoria (`FOR UPDATE`), verifica estado,
   * duplicado y cupo, e inserta. Sin el bloqueo dos peticiones simultáneas
   * podrían leer el mismo conteo y superar `slots`.
   */
  async join(callId: string, userId: string): Promise<CallResponse> {
    await this.prisma.$transaction(async (tx) => {
      // Bloquea la fila y valida existencia/estado dentro de la transacción.
      const locked = await lockOpenCall(tx, callId);

      if (locked.created_by_user_id === userId) {
        throw new AppError(
          409,
          'CALL_ORGANIZER_CANNOT_JOIN',
          'El organizador no ocupa un cupo de su propia convocatoria.',
        );
      }

      const already = await tx.callParticipant.findUnique({
        where: { callId_userId: { callId, userId } },
        select: { userId: true },
      });

      if (already) {
        throw new AppError(
          409,
          'CALL_ALREADY_JOINED',
          'Ya estás adherido a esta convocatoria.',
        );
      }

      const joined = await tx.callParticipant.count({ where: { callId } });

      if (joined >= locked.slots) {
        throw new AppError(
          409,
          'CALL_FULL',
          'La convocatoria ya no tiene cupos disponibles.',
        );
      }

      await insertParticipant(tx, callId, userId);
    });

    return this.get(callId);
  }
}

interface LockedCall {
  id: string;
  created_by_user_id: string;
  slots: number;
  status: CallStatus;
  booking_status: BookingStatus;
}

interface LockedBooking {
  id: string;
  establishment_id: string;
  status: BookingStatus;
}

/**
 * Valida y normaliza el cuerpo de una convocatoria.
 *
 * Fuera de la clase para mantener `createForBooking` por debajo del tope de
 * líneas por método del presupuesto de arquitectura.
 */
function parseCallInput(dto: CreateCallDto): {
  description: string;
  slots: number;
} {
  const description =
    typeof dto.description === 'string' ? dto.description.trim() : '';
  const slots = Number(dto.slots);

  if (description.length < 10 || description.length > 1000) {
    throw validationError(
      'description',
      'La descripción debe tener entre 10 y 1000 caracteres.',
    );
  }

  if (
    !Number.isInteger(slots) ||
    slots < CALL_SLOTS_MIN ||
    slots > CALL_SLOTS_MAX
  ) {
    throw validationError(
      'slots',
      `Los cupos deben ser un entero entre ${CALL_SLOTS_MIN} y ${CALL_SLOTS_MAX}.`,
    );
  }

  return { description, slots };
}

/**
 * Lee la convocatoria con `FOR UPDATE` y rechaza inexistente, cerrada o con la
 * reserva cancelada. Bloquea también la reserva: una cancelación concurrente
 * espera y no deja adherirse a una convocatoria que ya no tiene partido.
 */
async function lockOpenCall(
  tx: Prisma.TransactionClient,
  callId: string,
): Promise<LockedCall> {
  const rows = await tx.$queryRaw<LockedCall[]>`
    SELECT c.id, c.created_by_user_id, c.slots, c.status,
           b.status AS booking_status
    FROM calls c
    JOIN bookings b ON b.id = c.booking_id
    WHERE c.id = ${callId}::uuid
    FOR UPDATE OF c, b
  `;

  const locked = rows[0];

  if (!locked) {
    throw new AppError(404, 'CALL_NOT_FOUND', 'La convocatoria no existe.');
  }

  if (locked.status !== CallStatus.open) {
    throw new AppError(
      409,
      'CALL_NOT_OPEN',
      'La convocatoria ya no admite adhesiones.',
    );
  }

  if (locked.booking_status === BookingStatus.cancelled) {
    throw new AppError(
      409,
      'CALL_BOOKING_CANCELLED',
      'La reserva de la convocatoria está cancelada.',
    );
  }

  if (locked.booking_status !== BookingStatus.confirmed) {
    throw new AppError(
      409,
      'CALL_BOOKING_NOT_CONFIRMED',
      'La reserva de la convocatoria ya no está confirmada.',
    );
  }

  return locked;
}

/**
 * Bloquea la reserva del jugador (`FOR SHARE`) para crear la convocatoria.
 * El filtro por `player_id` es la regla de propiedad: el creador de la reserva
 * puede ser el personal de la sede, pero convoca el jugador.
 */
async function lockPlayerBooking(
  tx: Prisma.TransactionClient,
  bookingId: string,
  playerId: string,
): Promise<LockedBooking | undefined> {
  const rows = await tx.$queryRaw<LockedBooking[]>`
    SELECT id, establishment_id, status
    FROM bookings
    WHERE id = ${bookingId}::uuid AND player_id = ${playerId}::uuid
    FOR SHARE
  `;

  return rows[0];
}

/** Inserta la adhesión traduciendo la PK duplicada a 409. */
async function insertParticipant(
  tx: Prisma.TransactionClient,
  callId: string,
  userId: string,
): Promise<void> {
  try {
    await tx.callParticipant.create({ data: { callId, userId } });
  } catch (error: unknown) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new AppError(
        409,
        'CALL_ALREADY_JOINED',
        'Ya estás adherido a esta convocatoria.',
      );
    }

    throw error;
  }
}

function toCallResponse(call: CallRow): CallResponse {
  const joinedCount = call.participants.length;

  return {
    id: call.id,
    establishmentId: call.establishmentId,
    bookingId: call.bookingId,
    createdByUserId: call.createdByUserId,
    description: call.description,
    slots: call.slots,
    status: call.status,
    joinedCount,
    remainingSlots: Math.max(call.slots - joinedCount, 0),
    createdAt: call.createdAt.toISOString(),
    participants: call.participants.map((participant) => ({
      userId: participant.userId,
      joinedAt: participant.joinedAt.toISOString(),
    })),
  };
}

function validationError(field: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field, constraints: [message] },
  ]);
}

function bookingNotFound(): AppError {
  return new AppError(
    404,
    'BOOKING_NOT_FOUND',
    'La reserva no existe o no te pertenece.',
  );
}

function bookingNotConfirmed(): AppError {
  return new AppError(
    409,
    'CALL_BOOKING_NOT_CONFIRMED',
    'Solo se puede lanzar una convocatoria sobre una reserva confirmada.',
  );
}

function clampCallsLimit(value: number | undefined): number {
  if (!value || Number.isNaN(value)) return CALLS_LIST_DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(value), 1), CALLS_LIST_MAX_LIMIT);
}

/** Condición de la página siguiente sobre `(createdAt, id)` descendente. */
function cursorFilters(
  cursor: { createdAt: string; id: string } | undefined,
): Prisma.CallWhereInput[] {
  if (!cursor) return [];

  return [
    {
      OR: [
        { createdAt: { lt: new Date(cursor.createdAt) } },
        { createdAt: new Date(cursor.createdAt), id: { lt: cursor.id } },
      ],
    },
  ];
}

function toCallSummaryResponse(
  call: CallSummaryRow,
  joinedCallIds: Set<string>,
  userId: string,
): CallSummaryResponse {
  const joinedCount = call._count.participants;

  return {
    id: call.id,
    establishmentId: call.establishmentId,
    description: call.description,
    slots: call.slots,
    status: call.status,
    joinedCount,
    remainingSlots: Math.max(call.slots - joinedCount, 0),
    createdAt: call.createdAt.toISOString(),
    joinedByMe: joinedCallIds.has(call.id),
    organizedByMe: call.createdByUserId === userId,
  };
}
