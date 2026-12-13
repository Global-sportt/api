import { Injectable } from '@nestjs/common';
import { AppLogger } from '@/common/logging/app-logger.service';
import { PrismaService } from '@/prisma/prisma.service';
import { CHAT_MESSAGE_MAX_LENGTH } from './chat.constants';
import { chatMessageInvalid, chatMessageNotFound } from './chat-errors';
import { decideChatReply, type ChatReplyContext } from './chat-access.policy';
import { chatThreadReadonly, chatSendForbidden } from './chat-errors';
import { ChatNoticesService } from './chat-notices.service';
import { toMessage } from './chat.mapper';
import { chatMessageSelect, type ChatMessageResponse, type ChatThreadRow } from './chat.types';

/** Rechaza un envío cuando el hilo está cerrado o el actor no puede responder. */
export function assertCanChatWrite(context: ChatReplyContext): void {
  const decision = decideChatReply(context);

  if (decision.readOnly) throw chatThreadReadonly();
  if (!decision.canReply) throw chatSendForbidden();
}

/** Recorta el cuerpo y aplica el límite del contrato (1..1000). */
export function normalizeChatBody(rawBody: string): string {
  const body = typeof rawBody === 'string' ? rawBody.trim() : '';

  if (body.length === 0) {
    throw chatMessageInvalid('El mensaje no puede estar vacío.');
  }
  if (body.length > CHAT_MESSAGE_MAX_LENGTH) {
    throw chatMessageInvalid(
      `El mensaje no puede superar ${CHAT_MESSAGE_MAX_LENGTH} caracteres.`,
    );
  }

  return body;
}

/**
 * Escritura de mensajes y recibos de lectura.
 *
 * Guardar el mensaje y mover `last_message_at` ocurre en una transacción; el
 * aviso (in-app + push simulado) va después y nunca revierte el mensaje.
 */
@Injectable()
export class ChatMessagingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notices: ChatNoticesService,
    private readonly logger: AppLogger,
  ) {}

  async appendMessage(
    thread: ChatThreadRow,
    authorUserId: string,
    body: string,
  ): Promise<ChatMessageResponse> {
    const message = await this.prisma.$transaction(async (tx) => {
      const created = await tx.chatMessage.create({
        data: {
          threadId: thread.id,
          establishmentId: thread.establishmentId,
          authorUserId,
          body,
        },
        select: chatMessageSelect,
      });

      await tx.chatThread.update({
        where: { id: thread.id },
        data: { lastMessageAt: created.createdAt },
      });

      return created;
    });

    await this.notices.notifyMessage({
      messageId: message.id,
      threadId: thread.id,
      establishmentId: thread.establishmentId,
      kind: thread.kind,
      playerId: thread.playerId,
      bookingId: thread.bookingId,
      authorUserId,
    });

    this.logger.raw.info(
      {
        event: 'chat.message_created',
        threadId: thread.id,
        messageId: message.id,
        establishmentId: thread.establishmentId,
        kind: thread.kind,
        authorUserId,
      },
      'chat_message_created',
    );

    return toMessage(message, authorUserId, thread.playerId);
  }

  async markRead(
    threadId: string,
    viewerId: string,
    lastMessageId: string,
  ): Promise<{ threadId: string; readAt: string; unreadCount: number }> {
    const target = await this.prisma.chatMessage.findFirst({
      where: { id: lastMessageId, threadId },
      select: { id: true, createdAt: true },
    });

    if (!target) throw chatMessageNotFound();

    const pending = await this.prisma.chatMessage.findMany({
      where: {
        threadId,
        authorUserId: { not: viewerId },
        createdAt: { lte: target.createdAt },
      },
      select: { id: true },
    });

    const readAt = new Date();

    if (pending.length > 0) {
      await this.prisma.chatMessageRead.createMany({
        data: pending.map((message) => ({
          messageId: message.id,
          userId: viewerId,
          readAt,
        })),
        skipDuplicates: true,
      });
    }

    return {
      threadId,
      readAt: readAt.toISOString(),
      unreadCount: await this.prisma.chatMessage.count({
        where: {
          threadId,
          authorUserId: { not: viewerId },
          reads: { none: { userId: viewerId } },
        },
      }),
    };
  }
}
