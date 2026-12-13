import { Injectable } from '@nestjs/common';

import { ChatClientService } from './chat-client.service';
import { ChatEstablishmentService, type ChatThreadFilter } from './chat-establishment.service';
import { CHAT_LIST_DEFAULT_LIMIT } from './chat.constants';
import type {
  ChatMessageResponse,
  ChatReadResponse,
  ChatThreadDetail,
  ChatThreadListResponse,
} from './chat.types';

/**
 * Fachada del chat cliente ↔ sede.
 *
 * Mantiene una sola superficie para los controladores y delega en los dos
 * servicios de audiencia, que comparten `ChatStore` (lecturas con alcance) y
 * `ChatMessagingService` (escritura + avisos). La separación existe porque el
 * presupuesto de arquitectura limita líneas/métodos por clase.
 */
@Injectable()
export class ChatService {
  constructor(
    private readonly client: ChatClientService,
    private readonly establishment: ChatEstablishmentService,
  ) {}

  getGeneralThreadForClient(
    actorId: string,
    establishmentId: string,
  ): Promise<ChatThreadDetail> {
    return this.client.getGeneralThreadForClient(actorId, establishmentId);
  }

  sendGeneralMessageForClient(
    actorId: string,
    establishmentId: string,
    rawBody: string,
  ): Promise<ChatMessageResponse> {
    return this.client.sendGeneralMessageForClient(
      actorId,
      establishmentId,
      rawBody,
    );
  }

  markGeneralThreadReadForClient(
    actorId: string,
    establishmentId: string,
    lastMessageId: string,
  ): Promise<ChatReadResponse> {
    return this.client.markGeneralThreadReadForClient(
      actorId,
      establishmentId,
      lastMessageId,
    );
  }

  getBookingThreadForClient(
    actorId: string,
    bookingId: string,
  ): Promise<ChatThreadDetail> {
    return this.client.getBookingThreadForClient(actorId, bookingId);
  }

  sendBookingMessageForClient(
    actorId: string,
    bookingId: string,
    rawBody: string,
  ): Promise<ChatMessageResponse> {
    return this.client.sendBookingMessageForClient(
      actorId,
      bookingId,
      rawBody,
    );
  }

  markBookingThreadReadForClient(
    actorId: string,
    bookingId: string,
    lastMessageId: string,
  ): Promise<ChatReadResponse> {
    return this.client.markBookingThreadReadForClient(
      actorId,
      bookingId,
      lastMessageId,
    );
  }

  listThreadsForEstablishment(
    actorId: string,
    establishmentId: string,
    filter: ChatThreadFilter,
    limit = CHAT_LIST_DEFAULT_LIMIT,
  ): Promise<ChatThreadListResponse> {
    return this.establishment.listThreadsForEstablishment(
      actorId,
      establishmentId,
      filter,
      limit,
    );
  }

  getThreadForEstablishment(
    actorId: string,
    establishmentId: string,
    threadId: string,
  ): Promise<ChatThreadDetail> {
    return this.establishment.getThreadForEstablishment(
      actorId,
      establishmentId,
      threadId,
    );
  }

  sendReplyForEstablishment(
    actorId: string,
    establishmentId: string,
    threadId: string,
    rawBody: string,
  ): Promise<ChatMessageResponse> {
    return this.establishment.sendReplyForEstablishment(
      actorId,
      establishmentId,
      threadId,
      rawBody,
    );
  }

  markThreadReadForEstablishment(
    actorId: string,
    establishmentId: string,
    threadId: string,
    lastMessageId: string,
  ): Promise<ChatReadResponse> {
    return this.establishment.markThreadReadForEstablishment(
      actorId,
      establishmentId,
      threadId,
      lastMessageId,
    );
  }

  getBookingThreadForEstablishment(
    actorId: string,
    establishmentId: string,
    bookingId: string,
  ): Promise<ChatThreadDetail> {
    return this.establishment.getBookingThreadForEstablishment(
      actorId,
      establishmentId,
      bookingId,
    );
  }

  sendBookingReplyForEstablishment(
    actorId: string,
    establishmentId: string,
    bookingId: string,
    rawBody: string,
  ): Promise<ChatMessageResponse> {
    return this.establishment.sendBookingReplyForEstablishment(
      actorId,
      establishmentId,
      bookingId,
      rawBody,
    );
  }

  markBookingThreadReadForEstablishment(
    actorId: string,
    establishmentId: string,
    bookingId: string,
    lastMessageId: string,
  ): Promise<ChatReadResponse> {
    return this.establishment.markBookingThreadReadForEstablishment(
      actorId,
      establishmentId,
      bookingId,
      lastMessageId,
    );
  }
}
