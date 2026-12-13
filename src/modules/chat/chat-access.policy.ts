import { BookingStatus, ChatThreadKind } from '@prisma/client';

/** Lado del hilo al que pertenece el actor autenticado. */
export type ChatActorSide = 'client' | 'establishment';

/** Estados de reserva en los que el hilo queda en solo lectura. */
export const CHAT_TERMINAL_BOOKING_STATUSES: ReadonlySet<BookingStatus> =
  new Set([
    BookingStatus.completed,
    BookingStatus.cancelled,
    BookingStatus.expired,
    BookingStatus.no_show,
  ]);

export type ChatCloseReason = 'booking_closed' | 'establishment_suspended';

export interface ChatThreadStateInput {
  kind: ChatThreadKind;
  /** Estado de la reserva; `null` en hilos generales. */
  bookingStatus: BookingStatus | null;
  /** La sede está `suspended`: nadie escribe hasta que se reactive. */
  establishmentSuspended: boolean;
}

export interface ChatThreadState {
  /** El hilo no admite mensajes nuevos, para nadie. */
  readOnly: boolean;
  closeReason: ChatCloseReason | null;
}

/**
 * Estado del hilo.
 *
 * Un hilo de reserva se cierra cuando la reserva llega a un estado terminal
 * (`completed`, `cancelled`, `expired`, `no_show`). Un hilo general nunca se
 * cierra por la reserva de contexto: solo cuando la sede está suspendida.
 */
export function chatThreadState(input: ChatThreadStateInput): ChatThreadState {
  if (input.establishmentSuspended) {
    return { readOnly: true, closeReason: 'establishment_suspended' };
  }

  if (
    input.kind === ChatThreadKind.booking &&
    input.bookingStatus !== null &&
    CHAT_TERMINAL_BOOKING_STATUSES.has(input.bookingStatus)
  ) {
    return { readOnly: true, closeReason: 'booking_closed' };
  }

  return { readOnly: false, closeReason: null };
}

export interface ChatReplyContext extends ChatThreadStateInput {
  side: ChatActorSide;
  /** El actor tiene una membresía activa con el grupo de sistema `owner`. */
  isOwner: boolean;
  /** El actor tiene el grupo global `platform-admin`. */
  isPlatformAdmin: boolean;
  /** `Booking.responsibleAdminId === actor`. */
  isResponsibleAdmin: boolean;
}

export type ChatReplyDeniedReason = 'readonly' | 'not_responsible';

export interface ChatReplyDecision extends ChatThreadState {
  /** El actor concreto puede enviar en este momento. */
  canReply: boolean;
  deniedReason: ChatReplyDeniedReason | null;
}

/**
 * Regla de objeto del chat, independiente del PDP.
 *
 * El permiso `chat:send` con alcance `establishment` autoriza a **responder en
 * la sede**, no en cualquier hilo de reserva: el ticket reserva esa respuesta al
 * responsable de la reserva y al dueño (o a un platform-admin, que ya puede
 * entrar a la sede). El cliente siempre responde sus propios hilos (el alcance
 * `own` y la consulta por `player_id` lo limitan a ellos).
 *
 * En un hilo cerrado la razón es `readonly` y gana a cualquier rol.
 */
export function decideChatReply(context: ChatReplyContext): ChatReplyDecision {
  const state = chatThreadState(context);

  if (state.readOnly) {
    return { ...state, canReply: false, deniedReason: 'readonly' };
  }

  if (context.side === 'client') {
    return { ...state, canReply: true, deniedReason: null };
  }

  if (
    context.kind === ChatThreadKind.general ||
    context.isOwner ||
    context.isPlatformAdmin ||
    context.isResponsibleAdmin
  ) {
    return { ...state, canReply: true, deniedReason: null };
  }

  return { ...state, canReply: false, deniedReason: 'not_responsible' };
}

/** Lado del actor dentro de un hilo concreto. */
export function chatActorSide(
  actorId: string,
  threadPlayerId: string,
): ChatActorSide {
  return actorId === threadPlayerId ? 'client' : 'establishment';
}
