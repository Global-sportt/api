import {
  BookingStatus,
  ChatThreadKind,
  PaymentMethod,
  Prisma,
} from '@prisma/client';
import type { ChatCloseReason } from './chat-access.policy';

/** Punto de vista con el que se pinta el hilo. */
export type ChatViewer = 'client' | 'admin';

/** Rol del autor dentro del hilo (el portal lo usa para alinear los globos). */
export type ChatSenderRole = 'client' | 'admin';

/**
 * Estado de pago que muestra el contexto de reserva. La API no tiene un campo
 * de pago a nivel de reserva: se deriva del último pago con tarjeta y del
 * estado de la reserva (ver `chat.service.ts`).
 */
export type ChatPaymentStatus = 'pending' | 'paid' | 'refunded' | 'not_required';

export interface ChatParticipant {
  id: string;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface ChatEstablishmentSummary {
  id: string;
  name: string;
  timezone: string;
}

/** Contexto de reserva congelado que viaja en el hilo (solo lectura). */
export interface ChatBookingContext {
  bookingId: string;
  publicCode: string;
  space: { id: string; name: string };
  startsAt: string;
  endsAt: string;
  status: BookingStatus;
  paymentMethod: PaymentMethod;
  paymentStatus: ChatPaymentStatus;
  totalMinor: string;
  currency: string;
}

export interface ChatMessageResponse {
  id: string;
  threadId: string;
  body: string;
  senderRole: ChatSenderRole;
  author: ChatParticipant;
  createdAt: string;
  /**
   * Momento en que **este** usuario leyó el mensaje. Es `null` en los mensajes
   * propios (el autor no se lee a sí mismo) y en los que aún no ha leído.
   */
  readAt: string | null;
}

/** Hilo sin mensajes: lo que pinta la bandeja. */
export interface ChatThreadSummary {
  /** `null` mientras el hilo general no tiene mensajes (nunca se crea en un GET). */
  id: string | null;
  kind: ChatThreadKind;
  viewer: ChatViewer;
  establishment: ChatEstablishmentSummary;
  client: ChatParticipant;
  status: 'open' | 'closed';
  readOnly: boolean;
  canReply: boolean;
  closeReason: ChatCloseReason | null;
  unreadCount: number;
  lastMessage: ChatMessageResponse | null;
  context: ChatBookingContext | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/** Hilo completo con los mensajes más recientes en orden ascendente. */
export interface ChatThreadDetail extends ChatThreadSummary {
  messages: ChatMessageResponse[];
}

export interface ChatThreadListResponse {
  items: ChatThreadSummary[];
}

export interface ChatReadResponse {
  threadId: string;
  readAt: string;
  unreadCount: number;
}

/** Roles del actor en la sede, resueltos desde los grupos de sistema. */
export interface ChatActorRoles {
  isOwner: boolean;
  isPlatformAdmin: boolean;
}

/** Fila de hilo con lo que la lista y el detalle necesitan pintar. */
export const chatThreadSelect = {
  id: true,
  kind: true,
  establishmentId: true,
  playerId: true,
  bookingId: true,
  lastMessageAt: true,
  createdAt: true,
  updatedAt: true,
  establishment: {
    select: { id: true, name: true, timezone: true, status: true },
  },
  player: {
    select: {
      id: true,
      profile: { select: { displayName: true, avatarUrl: true } },
    },
  },
  booking: {
    select: {
      id: true,
      publicCode: true,
      establishmentId: true,
      playerId: true,
      startsAt: true,
      endsAt: true,
      status: true,
      paymentMethod: true,
      totalMinor: true,
      currency: true,
      space: { select: { id: true, name: true } },
      cardPayments: {
        select: { status: true },
        orderBy: { createdAt: 'desc' },
        take: 1,
      },
    },
  },
  messages: {
    select: {
      id: true,
      threadId: true,
      authorUserId: true,
      body: true,
      createdAt: true,
      author: {
        select: {
          id: true,
          profile: { select: { displayName: true, avatarUrl: true } },
        },
      },
      reads: { select: { userId: true, readAt: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 1,
  },
} satisfies Prisma.ChatThreadSelect;

export type ChatThreadRow = Prisma.ChatThreadGetPayload<{
  select: typeof chatThreadSelect;
}>;

/** Mensaje con sus lecturas, para decidir `readAt` del usuario que consulta. */
export const chatMessageSelect = {
  id: true,
  threadId: true,
  authorUserId: true,
  body: true,
  createdAt: true,
  author: {
    select: {
      id: true,
      profile: { select: { displayName: true, avatarUrl: true } },
    },
  },
  reads: {
    select: { userId: true, readAt: true },
    orderBy: { readAt: 'asc' },
  },
} satisfies Prisma.ChatMessageSelect;

export type ChatMessageRow = Prisma.ChatMessageGetPayload<{
  select: typeof chatMessageSelect;
}>;

/** Fila de reserva para contexto y para hilos por reserva. */
export const chatBookingSelect = {
  id: true,
  publicCode: true,
  establishmentId: true,
  playerId: true,
  startsAt: true,
  endsAt: true,
  status: true,
  paymentMethod: true,
  totalMinor: true,
  currency: true,
  space: { select: { id: true, name: true } },
  cardPayments: {
    select: { status: true },
    orderBy: { createdAt: 'desc' },
    take: 1,
  },
} satisfies Prisma.BookingSelect;

export type ChatBookingRow = Prisma.BookingGetPayload<{
  select: typeof chatBookingSelect;
}>;
