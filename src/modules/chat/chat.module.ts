import { Module } from '@nestjs/common';
import { AUTHZ_PERMISSION_RESOLVER } from '@/common/authz/authorization.types';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { AuthzModule } from '@/common/authz/authz.module';
import { PermissionResolver } from '@/common/authz/permission-resolver.service';
import { TenantGuard } from '@/common/guards/tenant.guard';
import { BookingResponsibilityReader } from './booking-responsibility.reader';
import { ChatClientService } from './chat-client.service';
import { ChatEstablishmentService } from './chat-establishment.service';
import { ChatMessagingService } from './chat-messaging.service';
import { ChatMessageStore } from './chat-message.store';
import { ChatNoticesService } from './chat-notices.service';
import { ChatStore } from './chat.store';
import {
  ClientBookingChatController,
  ClientChatThreadController,
  EstablishmentBookingChatController,
  EstablishmentChatController,
} from './chat.controller';
import { ChatService } from './chat.service';

@Module({
  imports: [AuthzModule],
  controllers: [
    ClientChatThreadController,
    ClientBookingChatController,
    EstablishmentChatController,
    EstablishmentBookingChatController,
  ],
  providers: [
    ChatStore,
    ChatMessageStore,
    ChatMessagingService,
    ChatClientService,
    ChatEstablishmentService,
    ChatService,
    ChatNoticesService,
    BookingResponsibilityReader,
    TenantGuard,
    AuthorizationGuard,
    {
      provide: AUTHZ_PERMISSION_RESOLVER,
      useExisting: PermissionResolver,
    },
  ],
  exports: [ChatService],
})
export class ChatModule {}
