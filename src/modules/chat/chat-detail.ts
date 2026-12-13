import type { ChatStore } from './chat.store';
import type { ChatMessageStore } from './chat-message.store';
import { toSummary } from './chat.mapper';
import type {
  ChatActorRoles,
  ChatBookingContext,
  ChatThreadDetail,
  ChatThreadRow,
  ChatViewer,
} from './chat.types';

/**
 * Detalle de un hilo: mensajes recientes, contador de no leídos y contexto de
 * reserva. El contexto se puede pasar ya cargado para no repetir la consulta.
 */
export async function buildThreadDetail(
  store: ChatStore,
  messagesStore: ChatMessageStore,
  row: ChatThreadRow,
  viewer: ChatViewer,
  actorId: string,
  roles: ChatActorRoles,
  responsibleAdminId: string | null,
  context?: ChatBookingContext | null,
): Promise<ChatThreadDetail> {
  const [messages, unreadCount, resolvedContext] = await Promise.all([
    messagesStore.loadMessages(row.id, actorId, row.playerId),
    messagesStore.countUnread(row.id, actorId),
    context !== undefined ? Promise.resolve(context) : store.contextFor(row),
  ]);

  return {
    ...toSummary(row, {
      viewer,
      actorId,
      roles,
      responsibleAdminId,
      unreadCount,
      context: resolvedContext,
    }),
    messages,
  };
}
