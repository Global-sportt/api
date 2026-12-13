import { Injectable } from '@nestjs/common';
import {
  ChatNoticeChannel,
  ChatNoticeStatus,
  ChatThreadKind,
  MembershipStatus,
} from '@prisma/client';
import { AppLogger } from '@/common/logging/app-logger.service';
import { PrismaService } from '@/prisma/prisma.service';
import {
  SYSTEM_KEY_OWNER,
  SYSTEM_KEY_STAFF,
} from '@/common/authz/permissions';
import { BookingResponsibilityReader } from './booking-responsibility.reader';
import { chatNoticeLink } from './chat.constants';

export interface ChatNoticeInput {
  messageId: string;
  threadId: string;
  establishmentId: string;
  kind: ChatThreadKind;
  /** Cliente del hilo: recibe el aviso cuando escribe la sede. */
  playerId: string;
  bookingId: string | null;
  authorUserId: string;
}

/**
 * Avisos del chat: fila `in_app` para la bandeja del portal y fila `push` para
 * el conector móvil.
 *
 * No hay FCM/APNs en esta entrega: el "push" es el registro del handoff que el
 * conector real consumirá, y se escribe en la misma tabla para que un reintento
 * actualice la fila en lugar de duplicarla. La entrega nunca hace fallar el
 * mensaje ya guardado: un error se registra y se pierde el aviso, no el envío.
 */
@Injectable()
export class ChatNoticesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly responsibilities: BookingResponsibilityReader,
    private readonly logger: AppLogger,
  ) {}

  async notifyMessage(input: ChatNoticeInput): Promise<void> {
    try {
      const recipients = await this.resolveRecipients(input);
      const targets = [...new Set(recipients)].filter(
        (recipientId) => recipientId !== input.authorUserId,
      );

      if (targets.length === 0) return;

      const link = chatNoticeLink(input.threadId);

      await this.prisma.chatMessageNotice.createMany({
        data: targets.flatMap((recipientUserId) =>
          [ChatNoticeChannel.in_app, ChatNoticeChannel.push].map((channel) => ({
            messageId: input.messageId,
            establishmentId: input.establishmentId,
            recipientUserId,
            link,
            channel,
            status: ChatNoticeStatus.delivered,
          })),
        ),
        skipDuplicates: true,
      });

      this.logger.raw.info(
        {
          event: 'chat.notice_dispatched',
          threadId: input.threadId,
          messageId: input.messageId,
          establishmentId: input.establishmentId,
          recipients: targets.length,
          channels: [ChatNoticeChannel.in_app, ChatNoticeChannel.push],
          pushTransport: 'mock',
        },
        'chat_notice_dispatched',
      );
    } catch (error) {
      this.logger.raw.error(
        {
          event: 'chat.notice_failed',
          threadId: input.threadId,
          messageId: input.messageId,
          establishmentId: input.establishmentId,
          error: error instanceof Error ? error.message : String(error),
        },
        'chat_notice_failed',
      );
    }
  }

  private async resolveRecipients(input: ChatNoticeInput): Promise<string[]> {
    // El cliente escribe: avisa al lado de la sede (bandeja y push).
    if (input.authorUserId === input.playerId) {
      return this.establishmentRecipients(input);
    }

    // La sede responde: avisa al cliente del hilo.
    return [input.playerId];
  }

  private async establishmentRecipients(
    input: ChatNoticeInput,
  ): Promise<string[]> {
    if (input.kind === ChatThreadKind.booking && input.bookingId) {
      const responsible = await this.responsibilities.findResponsibleAdminIds(
        input.establishmentId,
        [input.bookingId],
      );
      const responsibleId = responsible.get(input.bookingId);

      // El hilo de reserva solo lo responden el responsable y el dueño: avisar
      // al resto del staff sería ruido sobre algo que no pueden contestar.
      if (responsibleId) return [responsibleId];

      return this.membersOf(input.establishmentId, [SYSTEM_KEY_OWNER]);
    }

    return this.membersOf(input.establishmentId, [
      SYSTEM_KEY_OWNER,
      SYSTEM_KEY_STAFF,
    ]);
  }

  private async membersOf(
    establishmentId: string,
    systemKeys: readonly string[],
  ): Promise<string[]> {
    const memberships = await this.prisma.membership.findMany({
      where: {
        establishmentId,
        status: MembershipStatus.active,
        groups: {
          some: { group: { systemKey: { in: [...systemKeys] } } },
        },
      },
      select: { userId: true },
    });

    return memberships.map((membership) => membership.userId);
  }
}
