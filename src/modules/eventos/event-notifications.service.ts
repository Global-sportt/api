import { Injectable } from '@nestjs/common';
import { EventNotificationType, Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import {
  EventNotificationDto,
  ListEventNotificationsQueryDto,
  NOTIFICATIONS_DEFAULT_LIMIT,
  NOTIFICATIONS_MAX_LIMIT,
} from './dto/notification.dto';

interface JoinRequestNotificationInput {
  leaderId: string;
  establishmentId: string;
  competitionId: string;
  teamId: string;
  teamName: string;
}

const NOTIFICATION_INCLUDE = {
  id: true,
  type: true,
  title: true,
  body: true,
  competitionId: true,
  teamId: true,
  readAt: true,
  createdAt: true,
} satisfies Prisma.EventNotificationSelect;

type NotificationRecord = Prisma.EventNotificationGetPayload<{
  select: typeof NOTIFICATION_INCLUDE;
}>;

/**
 * Avisos in-app del módulo de eventos. Alcance mínimo: cuando un jugador
 * solicita entrar a un equipo privado, el líder recibe una fila en
 * `event_notifications` que consulta en `/me/eventos/notificaciones`.
 *
 * No hay correo, push ni cola externa: la entrega es la fila persistida y el
 * marcado de leído es idempotente.
 */
@Injectable()
export class EventNotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  async createTeamJoinRequest(
    tx: Prisma.TransactionClient,
    input: JoinRequestNotificationInput,
  ): Promise<void> {
    await tx.eventNotification.create({
      data: {
        userId: input.leaderId,
        establishmentId: input.establishmentId,
        competitionId: input.competitionId,
        teamId: input.teamId,
        type: EventNotificationType.team_join_request,
        title: 'Solicitud para unirse a tu equipo',
        body: `Un jugador solicitó unirse a ${input.teamName}.`,
      },
    });
  }

  async listMine(
    userId: string,
    query: ListEventNotificationsQueryDto,
  ): Promise<EventNotificationDto[]> {
    const limit = Math.min(
      Math.max(query.limit ?? NOTIFICATIONS_DEFAULT_LIMIT, 1),
      NOTIFICATIONS_MAX_LIMIT,
    );

    const notifications = await this.prisma.eventNotification.findMany({
      where: {
        userId,
        ...(query.unreadOnly ? { readAt: null } : {}),
      },
      select: NOTIFICATION_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    return notifications.map((notification) => this.toDto(notification));
  }

  async markRead(
    userId: string,
    notificationId: string,
  ): Promise<EventNotificationDto> {
    const notification = await this.prisma.eventNotification.findFirst({
      where: { id: notificationId, userId },
      select: { id: true, readAt: true },
    });

    if (!notification) {
      throw new AppError(
        404,
        'NOTIFICATION_NOT_FOUND',
        'La notificación no existe.',
      );
    }

    if (notification.readAt !== null) {
      const current = await this.prisma.eventNotification.findUniqueOrThrow({
        where: { id: notification.id },
        select: NOTIFICATION_INCLUDE,
      });
      return this.toDto(current);
    }

    const updated = await this.prisma.eventNotification.update({
      where: { id: notification.id },
      data: { readAt: new Date() },
      select: NOTIFICATION_INCLUDE,
    });

    return this.toDto(updated);
  }

  private toDto(notification: NotificationRecord): EventNotificationDto {
    return {
      id: notification.id,
      type: notification.type,
      title: notification.title,
      body: notification.body,
      competitionId: notification.competitionId,
      teamId: notification.teamId,
      readAt: notification.readAt?.toISOString() ?? null,
      createdAt: notification.createdAt.toISOString(),
    };
  }
}
