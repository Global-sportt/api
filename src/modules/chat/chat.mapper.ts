import {
  BookingStatus,
  CardPaymentStatus,
  ChatThreadKind,
  EstablishmentStatus,
} from '@prisma/client';
import { chatThreadState, decideChatReply } from './chat-access.policy';
import type {
  ChatActorRoles,
  ChatBookingContext,
  ChatBookingRow,
  ChatMessageResponse,
  ChatMessageRow,
  ChatParticipant,
  ChatPaymentStatus,
  ChatSenderRole,
  ChatThreadDetail,
  ChatThreadRow,
  ChatThreadSummary,
  ChatViewer,
} from './chat.types';

export function isSuspended(status: EstablishmentStatus): boolean {
  return status === EstablishmentStatus.suspended;
}

export function toParticipant(user: {
  id: string;
  profile: { displayName: string | null; avatarUrl: string | null } | null;
}): ChatParticipant {
  return {
    id: user.id,
    displayName: user.profile?.displayName ?? null,
    avatarUrl: user.profile?.avatarUrl ?? null,
  };
}

export function toContext(booking: ChatBookingRow): ChatBookingContext {
  return {
    bookingId: booking.id,
    publicCode: booking.publicCode,
    space: { id: booking.space.id, name: booking.space.name },
    startsAt: booking.startsAt.toISOString(),
    endsAt: booking.endsAt.toISOString(),
    status: booking.status,
    paymentMethod: booking.paymentMethod,
    paymentStatus: paymentStatusFor(booking),
    totalMinor: booking.totalMinor.toString(),
    currency: booking.currency,
  };
}

/**
 * La API no guarda un estado de pago por reserva. El contexto muestra:
 *
 * - `paid` si el último pago con tarjeta está aprobado;
 * - `pending` si hay un pago con tarjeta pendiente/rechazado, o si el cobro es
 *   en efectivo/transferencia y la reserva sigue viva (se cobra en la sede);
 * - `not_required` si la reserva se canceló o expiró sin pago aprobado.
 *
 * `refunded` queda en el tipo para cuando exista el reembolso; hoy el enum de
 * pagos no lo produce y la API nunca lo inventa.
 */
export function paymentStatusFor(booking: ChatBookingRow): ChatPaymentStatus {
  const lastCardPayment = booking.cardPayments[0]?.status;

  if (
    lastCardPayment === CardPaymentStatus.paid ||
    lastCardPayment === CardPaymentStatus.paid_unmatched
  ) {
    return 'paid';
  }

  if (lastCardPayment) return 'pending';

  if (
    booking.status === BookingStatus.cancelled ||
    booking.status === BookingStatus.expired
  ) {
    return 'not_required';
  }

  return 'pending';
}

export function toMessage(
  row: ChatMessageRow,
  viewerId: string,
  playerId: string,
): ChatMessageResponse {
  const senderRole: ChatSenderRole =
    row.authorUserId === playerId ? 'client' : 'admin';
  const read =
    row.authorUserId === viewerId
      ? undefined
      : row.reads.find((receipt) => receipt.userId === viewerId);

  return {
    id: row.id,
    threadId: row.threadId,
    body: row.body,
    senderRole,
    author: {
      id: row.author.id,
      displayName: row.author.profile?.displayName ?? null,
      avatarUrl: row.author.profile?.avatarUrl ?? null,
    },
    createdAt: row.createdAt.toISOString(),
    readAt: read?.readAt.toISOString() ?? null,
  };
}

export interface ThreadSummaryOptions {
  viewer: ChatViewer;
  actorId: string;
  roles: ChatActorRoles;
  responsibleAdminId: string | null;
  unreadCount: number;
  context: ChatBookingContext | null;
}

export function toSummary(
  row: ChatThreadRow,
  options: ThreadSummaryOptions,
): ChatThreadSummary {
  const bookingStatus = row.booking?.status ?? null;
  const suspended = isSuspended(row.establishment.status);
  const state = chatThreadState({
    kind: row.kind,
    bookingStatus,
    establishmentSuspended: suspended,
  });
  const decision = decideChatReply({
    kind: row.kind,
    bookingStatus,
    establishmentSuspended: suspended,
    side: options.viewer === 'client' ? 'client' : 'establishment',
    isOwner: options.roles.isOwner,
    isPlatformAdmin: options.roles.isPlatformAdmin,
    isResponsibleAdmin: options.responsibleAdminId === options.actorId,
  });

  const lastRow = row.messages[0];

  return {
    id: row.id,
    kind: row.kind,
    viewer: options.viewer,
    establishment: {
      id: row.establishment.id,
      name: row.establishment.name,
      timezone: row.establishment.timezone,
    },
    client: {
      id: row.player.id,
      displayName: row.player.profile?.displayName ?? null,
      avatarUrl: row.player.profile?.avatarUrl ?? null,
    },
    status: state.readOnly ? 'closed' : 'open',
    readOnly: state.readOnly,
    canReply: decision.canReply,
    closeReason: state.closeReason,
    unreadCount: options.unreadCount,
    lastMessage: lastRow
      ? toMessage(lastRow, options.actorId, row.playerId)
      : null,
    context: options.context,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface EmptyThreadParams {
  kind: ChatThreadKind;
  viewer: ChatViewer;
  establishment: {
    id: string;
    name: string;
    timezone: string;
    status: EstablishmentStatus;
  };
  client: ChatParticipant;
  context: ChatBookingContext | null;
  roles: ChatActorRoles;
}

export function emptyThread(params: EmptyThreadParams): ChatThreadDetail {
  const suspended = isSuspended(params.establishment.status);
  // Un hilo de reserva sin mensajes ya conoce el estado de su reserva: la
  // bandeja debe pintarlo cerrado si la reserva terminó, aunque no exista la
  // fila del hilo. Un hilo general nunca se cierra por una reserva.
  const bookingStatus =
    params.kind === ChatThreadKind.booking
      ? (params.context?.status ?? null)
      : null;
  const state = chatThreadState({
    kind: params.kind,
    bookingStatus,
    establishmentSuspended: suspended,
  });
  const decision = decideChatReply({
    kind: params.kind,
    bookingStatus,
    establishmentSuspended: suspended,
    side: params.viewer === 'client' ? 'client' : 'establishment',
    isOwner: params.roles.isOwner,
    isPlatformAdmin: params.roles.isPlatformAdmin,
    isResponsibleAdmin: false,
  });

  return {
    id: null,
    kind: params.kind,
    viewer: params.viewer,
    establishment: {
      id: params.establishment.id,
      name: params.establishment.name,
      timezone: params.establishment.timezone,
    },
    client: params.client,
    status: state.readOnly ? 'closed' : 'open',
    readOnly: state.readOnly,
    canReply: decision.canReply,
    closeReason: state.closeReason,
    unreadCount: 0,
    lastMessage: null,
    context: params.context,
    createdAt: null,
    updatedAt: null,
    messages: [],
  };
}
