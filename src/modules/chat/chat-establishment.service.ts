import { Injectable } from '@nestjs/common';
import { ChatThreadKind } from '@prisma/client';
import { buildThreadDetail } from './chat-detail';
import { chatMessageNotFound } from './chat-errors';
import {
  assertCanChatWrite,
  ChatMessagingService,
  normalizeChatBody,
} from './chat-messaging.service';
import {
  emptyThread,
  isSuspended,
  toContext,
  toParticipant,
  toSummary,
} from './chat.mapper';
import { ChatMessageStore } from './chat-message.store';
import { ChatStore } from './chat.store';
import { CHAT_LIST_DEFAULT_LIMIT } from './chat.constants';
import type {
  ChatMessageResponse,
  ChatReadResponse,
  ChatThreadDetail,
  ChatThreadListResponse,
  ChatThreadRow,
} from './chat.types';

export type ChatThreadFilter = 'pending' | 'all';

/**
 * Chat del lado de la sede.
 *
 * El personal consulta cualquier hilo de su sede (`chat:read`), pero en los
 * hilos de reserva solo responden el responsable de la reserva, el dueño o un
 * platform-admin. Un hilo de otra sede nunca se devuelve: 404, no 403.
 */
@Injectable()
export class ChatEstablishmentService {
  constructor(
    private readonly store: ChatStore,
    private readonly messages: ChatMessageStore,
    private readonly messaging: ChatMessagingService,
  ) {}

  async listThreadsForEstablishment(
    actorId: string,
    establishmentId: string,
    filter: ChatThreadFilter,
    limit = CHAT_LIST_DEFAULT_LIMIT,
  ): Promise<ChatThreadListResponse> {
    // La sede ya la validó `TenantGuard`; se relee para no listar si desapareció.
    await this.store.loadEstablishment(establishmentId);
    const roles = await this.store.loadActorRoles(actorId, establishmentId);
    const rows = await this.store.listGeneralThreads(establishmentId);

    const filtered =
      filter === 'pending'
        ? rows.filter((row) => row.messages[0]?.authorUserId === row.playerId)
        : rows;

    const page = filtered.slice(0, limit);
    const unread = await this.messages.unreadByThread(
      page.map((row) => row.id),
      actorId,
    );

    return {
      items: page.map((row) =>
        toSummary(row, {
          viewer: 'admin',
          actorId,
          roles,
          responsibleAdminId: null,
          unreadCount: unread.get(row.id) ?? 0,
          context: null,
        }),
      ),
    };
  }

  async getThreadForEstablishment(
    actorId: string,
    establishmentId: string,
    threadId: string,
  ): Promise<ChatThreadDetail> {
    const row = await this.store.findEstablishmentThread(
      establishmentId,
      threadId,
    );
    const roles = await this.store.loadActorRoles(actorId, establishmentId);
    const responsibleAdminId = await this.store.responsibleFor(row);

    return buildThreadDetail(
      this.store,
      this.messages,
      row,
      'admin',
      actorId,
      roles,
      responsibleAdminId,
    );
  }

  async sendReplyForEstablishment(
    actorId: string,
    establishmentId: string,
    threadId: string,
    rawBody: string,
  ): Promise<ChatMessageResponse> {
    const body = normalizeChatBody(rawBody);
    const row = await this.store.findEstablishmentThread(
      establishmentId,
      threadId,
    );

    return this.replyOnThread(row, actorId, body);
  }

  async markThreadReadForEstablishment(
    actorId: string,
    establishmentId: string,
    threadId: string,
    lastMessageId: string,
  ): Promise<ChatReadResponse> {
    const row = await this.store.findEstablishmentThread(
      establishmentId,
      threadId,
    );

    return this.messaging.markRead(row.id, actorId, lastMessageId);
  }

  async getBookingThreadForEstablishment(
    actorId: string,
    establishmentId: string,
    bookingId: string,
  ): Promise<ChatThreadDetail> {
    const booking = await this.store.loadEstablishmentBooking(
      establishmentId,
      bookingId,
    );
    const establishment = await this.store.loadEstablishment(establishmentId);
    const roles = await this.store.loadActorRoles(actorId, establishmentId);
    const client = await this.store.loadClient(booking.playerId);
    const context = toContext(booking);

    const row = await this.store.findThreadByBookingId(bookingId);

    if (!row) {
      return emptyThread({
        kind: ChatThreadKind.booking,
        viewer: 'admin',
        establishment,
        client: toParticipant(client),
        context,
        roles,
      });
    }

    const responsibleAdminId = await this.store.responsibleFor(row);

    return buildThreadDetail(
      this.store,
      this.messages,
      row,
      'admin',
      actorId,
      roles,
      responsibleAdminId,
      context,
    );
  }

  async sendBookingReplyForEstablishment(
    actorId: string,
    establishmentId: string,
    bookingId: string,
    rawBody: string,
  ): Promise<ChatMessageResponse> {
    const body = normalizeChatBody(rawBody);
    await this.store.loadEstablishmentBooking(establishmentId, bookingId);

    const row = await this.store.findThreadByBookingId(bookingId);
    if (!row || row.establishmentId !== establishmentId) {
      throw chatMessageNotFound();
    }

    return this.replyOnThread(row, actorId, body);
  }

  async markBookingThreadReadForEstablishment(
    actorId: string,
    establishmentId: string,
    bookingId: string,
    lastMessageId: string,
  ): Promise<ChatReadResponse> {
    await this.store.loadEstablishmentBooking(establishmentId, bookingId);

    const row = await this.store.findThreadByBookingId(bookingId);
    if (!row || row.establishmentId !== establishmentId) {
      throw chatMessageNotFound();
    }

    return this.messaging.markRead(row.id, actorId, lastMessageId);
  }

  private async replyOnThread(
    row: ChatThreadRow,
    actorId: string,
    body: string,
  ): Promise<ChatMessageResponse> {
    const roles = await this.store.loadActorRoles(
      actorId,
      row.establishmentId,
    );
    const responsibleAdminId = await this.store.responsibleFor(row);

    assertCanChatWrite({
      kind: row.kind,
      bookingStatus: row.booking?.status ?? null,
      establishmentSuspended: isSuspended(row.establishment.status),
      side: 'establishment',
      isOwner: roles.isOwner,
      isPlatformAdmin: roles.isPlatformAdmin,
      isResponsibleAdmin: responsibleAdminId === actorId,
    });

    return this.messaging.appendMessage(row, actorId, body);
  }
}
