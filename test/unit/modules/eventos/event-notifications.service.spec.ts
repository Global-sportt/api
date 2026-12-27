import { EventNotificationType } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  EventNotificationsService,
} from '@/modules/eventos/event-notifications.service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const LEADER_ID = '22222222-2222-4222-8222-222222222222';
const TEAM_ID = '33333333-3333-4333-8333-333333333333';
const COMPETITION_ID = '44444444-4444-4444-8444-444444444444';
const ESTABLISHMENT_ID = '55555555-5555-4555-8555-555555555555';
const NOTIFICATION_ID = '66666666-6666-4666-8666-666666666666';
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
      teamName: 'Los Cóndores',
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
