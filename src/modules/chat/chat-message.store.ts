import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { CHAT_DETAIL_MESSAGE_LIMIT } from './chat.constants';
import { toMessage } from './chat.mapper';
import {
  chatMessageSelect,
  type ChatMessageResponse,
} from './chat.types';

/**
 * Lecturas de mensajes y contadores de no leídos. Se separa de `ChatStore`
 * para respetar el presupuesto de métodos por clase; comparte la misma regla
 * de aislamiento: siempre se consulta por `threadId` ya autorizado.
 */
@Injectable()
export class ChatMessageStore {
  constructor(private readonly prisma: PrismaService) {}

  async loadMessages(
    threadId: string,
    viewerId: string,
    playerId: string,
  ): Promise<ChatMessageResponse[]> {
    const rows = await this.prisma.chatMessage.findMany({
      where: { threadId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: CHAT_DETAIL_MESSAGE_LIMIT,
      select: chatMessageSelect,
    });

    return rows.reverse().map((row) => toMessage(row, viewerId, playerId));
  }

  countUnread(threadId: string, viewerId: string): Promise<number> {
    return this.prisma.chatMessage.count({
      where: {
        threadId,
        authorUserId: { not: viewerId },
        reads: { none: { userId: viewerId } },
      },
    });
  }

  async unreadByThread(
    threadIds: readonly string[],
    viewerId: string,
  ): Promise<Map<string, number>> {
    if (threadIds.length === 0) return new Map();

    const rows = await this.prisma.chatMessage.findMany({
      where: {
        threadId: { in: [...threadIds] },
        authorUserId: { not: viewerId },
        reads: { none: { userId: viewerId } },
      },
      select: { threadId: true },
    });

    const counts = new Map<string, number>();
    for (const row of rows) {
      counts.set(row.threadId, (counts.get(row.threadId) ?? 0) + 1);
    }
    return counts;
  }
}
