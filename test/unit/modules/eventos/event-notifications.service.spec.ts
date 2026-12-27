import { EventNotificationType } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  EventNotificationsService,
} from '@/modules/eventos/event-notifications.service';
import { NOTIFICATION_ID, TEAM_NAME, UUID_1111, UUID_2222, UUID_3333, UUID_4444, UUID_5555 } from './mocks/event-fixtures';


const USER_ID = UUID_1111;
const LEADER_ID = UUID_2222;
const TEAM_ID = UUID_3333;
const COMPETITION_ID = UUID_4444;
const ESTABLISHMENT_ID = UUID_5555;
const NOW = new Date('2026-12-02T12:00:00.000Z');

function notificationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: NOTIFICATION_ID,
    type: EventNotificationType.team_join_request,
    title: 'Solicitud para unirse a tu equipo',
    body: 'Un jugador solicitó unirse a Los Cóndores.',
    competitionId: COMPETITION_ID,
    teamId: TEAM_ID,
    readAt: null,
    createdAt: NOW,
    ...overrides,
  };
}

interface NotificationsPrismaMock {
  eventNotification: {
    create: jest.Mock;
    findMany: jest.Mock;
    findFirst: jest.Mock;
    findUniqueOrThrow: jest.Mock;
    update: jest.Mock;
  };
}

function buildService() {
  const prisma: NotificationsPrismaMock = {
    eventNotification: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      update: jest.fn(),
    },
  };

  return {
    service: new EventNotificationsService(
      prisma as unknown as PrismaService,
    ),
    prisma,
  };
}

describe('EventNotificationsService', () => {
  it('crea el aviso de solicitud para el líder dentro de la transacción', async () => {
    const { service } = buildService();
    const tx = { eventNotification: { create: jest.fn() } };

    await service.createTeamJoinRequest(tx as never, {
      leaderId: LEADER_ID,
      establishmentId: ESTABLISHMENT_ID,
      competitionId: COMPETITION_ID,
      teamId: TEAM_ID,
      teamName: TEAM_NAME,
    });

    expect(tx.eventNotification.create).toHaveBeenCalledWith({
      data: {
        userId: LEADER_ID,
        establishmentId: ESTABLISHMENT_ID,
        competitionId: COMPETITION_ID,
        teamId: TEAM_ID,
        type: EventNotificationType.team_join_request,
        title: 'Solicitud para unirse a tu equipo',
        body: 'Un jugador solicitó unirse a Los Cóndores.',
      },
    });
  });

  it('lista mis avisos, filtra no leídos y limita el tamaño', async () => {
    const { service, prisma } = buildService();
    prisma.eventNotification.findMany.mockResolvedValue([notificationRow()]);

    const result = await service.listMine(USER_ID, {
      unreadOnly: true,
      limit: 500,
    });

    expect(prisma.eventNotification.findMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, readAt: null },
      select: expect.any(Object),
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    expect(result[0]).toMatchObject({
      id: NOTIFICATION_ID,
      teamId: TEAM_ID,
      readAt: null,
    });
  });

  it('usa 50 por defecto y no filtra cuando unreadOnly es false', async () => {
    const { service, prisma } = buildService();
    prisma.eventNotification.findMany.mockResolvedValue([]);

    await service.listMine(USER_ID, {});

    expect(prisma.eventNotification.findMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      select: expect.any(Object),
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  });

  it('marca leído un aviso pendiente', async () => {
    const { service, prisma } = buildService();
    prisma.eventNotification.findFirst.mockResolvedValue({
      id: NOTIFICATION_ID,
      readAt: null,
    });
    prisma.eventNotification.update.mockResolvedValue(
      notificationRow({ readAt: NOW }),
    );

    const result = await service.markRead(USER_ID, NOTIFICATION_ID);

    expect(prisma.eventNotification.update).toHaveBeenCalledWith({
      where: { id: NOTIFICATION_ID },
      data: { readAt: expect.any(Date) },
      select: expect.any(Object),
    });
    expect(result.readAt).toBe(NOW.toISOString());
  });

  it('es idempotente si el aviso ya estaba leído', async () => {
    const { service, prisma } = buildService();
    prisma.eventNotification.findFirst.mockResolvedValue({
      id: NOTIFICATION_ID,
      readAt: NOW,
    });
    prisma.eventNotification.findUniqueOrThrow.mockResolvedValue(
      notificationRow({ readAt: NOW }),
    );

    const result = await service.markRead(USER_ID, NOTIFICATION_ID);

    expect(prisma.eventNotification.update).not.toHaveBeenCalled();
    expect(result.readAt).toBe(NOW.toISOString());
  });

  it('oculta un aviso de otro usuario con 404', async () => {
    const { service, prisma } = buildService();
    prisma.eventNotification.findFirst.mockResolvedValue(null);

    await expect(
      service.markRead(USER_ID, NOTIFICATION_ID),
    ).rejects.toMatchObject({ code: 'NOTIFICATION_NOT_FOUND', status: 404 });
  });
});
