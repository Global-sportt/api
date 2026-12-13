import { Injectable } from '@nestjs/common';
import { ChatThreadKind } from '@prisma/client';
import { chatMessageNotFound } from './chat-errors';
import { buildThreadDetail } from './chat-detail';
import {
  assertCanChatWrite,
  ChatMessagingService,
  normalizeChatBody,
} from './chat-messaging.service';
import { emptyThread, isSuspended, toContext, toParticipant } from './chat.mapper';
import { ChatMessageStore } from './chat-message.store';
import { ChatStore } from './chat.store';
import type {
  ChatActorRoles,
  ChatMessageResponse,
  ChatReadResponse,
  ChatThreadDetail,
} from './chat.types';

const CLIENT_ROLES: ChatActorRoles = {
  isOwner: false,
  isPlatformAdmin: false,
};

/**
 * Chat del cliente: su hilo general con cada sede y el hilo único de cada
 * reserva propia. La frontera es el `playerId` del token; ninguna consulta
 * acepta una sede o una reserva de otro cliente.
 */
@Injectable()
export class ChatClientService {
  constructor(
    private readonly store: ChatStore,
    private readonly messages: ChatMessageStore,
    private readonly messaging: ChatMessagingService,
  ) {}

  async getGeneralThreadForClient(
    actorId: string,
    establishmentId: string,
  ): Promise<ChatThreadDetail> {
    const establishment = await this.store.loadEstablishment(establishmentId);
    const client = await this.store.loadClient(actorId);
    const contextBooking = await this.store.findContextBooking(
      establishmentId,
      actorId,
    );
    const context = contextBooking ? toContext(contextBooking) : null;

    const row = await this.store.findGeneralThread(establishmentId, actorId);

    if (!row) {
      return emptyThread({
        kind: ChatThreadKind.general,
        viewer: 'client',
        establishment,
        client: toParticipant(client),
        context,
        roles: CLIENT_ROLES,
      });
    }

    return buildThreadDetail(
      this.store,
      this.messages,
      row,
      'client',
      actorId,
      CLIENT_ROLES,
      null,
      context,
    );
  }

  async sendGeneralMessageForClient(
    actorId: string,
    establishmentId: string,
    rawBody: string,
  ): Promise<ChatMessageResponse> {
    const body = normalizeChatBody(rawBody);
    const establishment = await this.store.loadEstablishment(establishmentId);

    assertCanChatWrite({
      kind: ChatThreadKind.general,
      bookingStatus: null,
      establishmentSuspended: isSuspended(establishment.status),
      side: 'client',
      isOwner: false,
      isPlatformAdmin: false,
      isResponsibleAdmin: false,
    });

    const thread = await this.store.ensureGeneralThread(
      establishmentId,
      actorId,
    );

    return this.messaging.appendMessage(thread, actorId, body);
  }

  async markGeneralThreadReadForClient(
    actorId: string,
    establishmentId: string,
    lastMessageId: string,
  ): Promise<ChatReadResponse> {
    const thread = await this.store.findGeneralThread(
      establishmentId,
      actorId,
    );

    if (!thread) throw chatMessageNotFound();

    return this.messaging.markRead(thread.id, actorId, lastMessageId);
  }

  async getBookingThreadForClient(
    actorId: string,
    bookingId: string,
  ): Promise<ChatThreadDetail> {
    const booking = await this.store.loadClientBooking(actorId, bookingId);
    const establishment = await this.store.loadEstablishment(
      booking.establishmentId,
    );
    const client = await this.store.loadClient(actorId);
    const context = toContext(booking);

    const row = await this.store.findThreadByBookingId(bookingId);

    if (!row) {
      return emptyThread({
        kind: ChatThreadKind.booking,
        viewer: 'client',
        establishment,
        client: toParticipant(client),
        context,
        roles: CLIENT_ROLES,
      });
    }

    return buildThreadDetail(
      this.store,
      this.messages,
      row,
      'client',
      actorId,
      CLIENT_ROLES,
      null,
      context,
    );
  }

  async sendBookingMessageForClient(
    actorId: string,
    bookingId: string,
    rawBody: string,
  ): Promise<ChatMessageResponse> {
    const body = normalizeChatBody(rawBody);
    const booking = await this.store.loadClientBooking(actorId, bookingId);
    const establishment = await this.store.loadEstablishment(
      booking.establishmentId,
    );

    assertCanChatWrite({
      kind: ChatThreadKind.booking,
      bookingStatus: booking.status,
      establishmentSuspended: isSuspended(establishment.status),
      side: 'client',
      isOwner: false,
      isPlatformAdmin: false,
      isResponsibleAdmin: false,
    });

    const thread = await this.store.ensureBookingThread(booking);
    return this.messaging.appendMessage(thread, actorId, body);
  }

  async markBookingThreadReadForClient(
    actorId: string,
    bookingId: string,
    lastMessageId: string,
  ): Promise<ChatReadResponse> {
    await this.store.loadClientBooking(actorId, bookingId);

    const thread = await this.store.findThreadByBookingId(bookingId);
    if (!thread) throw chatMessageNotFound();

    return this.messaging.markRead(thread.id, actorId, lastMessageId);
  }
}
