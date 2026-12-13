import { Injectable } from '@nestjs/common';
import { BookingStatus, CallStatus, Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import type { CreateCallDto } from './dto/create-call.dto';
import {
  CALL_SLOTS_MAX,
  CALL_SLOTS_MIN,
} from './dto/create-call.dto';
import type { CallResponse } from './calls.types';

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

type CallRow = Prisma.CallGetPayload<{ select: typeof CALL_SELECT }>;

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

  /** Lanza la convocatoria de una reserva propia. */
  async createForBooking(
    userId: string,
    bookingId: string,
    dto: CreateCallDto,
  ): Promise<CallResponse> {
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

    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, createdByUserId: userId },
      select: { id: true, establishmentId: true, status: true },
    });

    // Una reserva ajena responde igual que una inexistente: no se revela que
    // existe la reserva de otro jugador.
    if (!booking) {
      throw new AppError(
        404,
        'BOOKING_NOT_FOUND',
        'La reserva no existe o no te pertenece.',
      );
    }

    if (booking.status !== BookingStatus.confirmed) {
      throw new AppError(
        409,
        'CALL_BOOKING_NOT_CONFIRMED',
        'Solo se puede lanzar una convocatoria sobre una reserva confirmada.',
      );
    }

    let createdId: string;

    try {
      const created = await this.prisma.call.create({
        data: {
          establishmentId: booking.establishmentId,
          bookingId: booking.id,
          createdByUserId: userId,
          description,
          slots,
        },
        select: { id: true },
      });
      createdId = created.id;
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
   * Adhesión con bloqueo de fila.
   *
   * La transacción bloquea la convocatoria (`FOR UPDATE`), verifica estado,
   * duplicado y cupo, e inserta. Sin el bloqueo dos peticiones simultáneas
   * podrían leer el mismo conteo y superar `slots`.
   */
  async join(callId: string, userId: string): Promise<CallResponse> {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{
          id: string;
          created_by_user_id: string;
          slots: number;
          status: CallStatus;
        }>
      >`
        SELECT id, created_by_user_id, slots, status
        FROM calls
        WHERE id = ${callId}::uuid
        FOR UPDATE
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
    });

    return this.get(callId);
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
