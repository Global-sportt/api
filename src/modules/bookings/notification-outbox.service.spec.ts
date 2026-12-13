import {
  NotificationPushKind,
  NotificationPushStatus,
} from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  MAX_PUSH_ATTEMPTS,
  NotificationOutboxService,
  retryDelayMs,
  type PushTransport,
} from './notification-outbox.service';

const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const PUSH_ID = '99999999-9999-4999-8999-999999999999';

interface PrismaMock {
  notificationDevice: { count: jest.Mock; findMany: jest.Mock };
  notificationPush: { create: jest.Mock; findMany: jest.Mock; updateMany: jest.Mock };
}

const message = {
  title: 'Reserva creada',
  body: 'Cancha 1 · Ana · Efectivo',
  data: { event: 'reserva.creada', url: '/reservas/abc' },
};

function buildService(options: { transportError?: Error } = {}) {
  const prisma: PrismaMock = {
    notificationDevice: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
    notificationPush: {
      create: jest.fn().mockResolvedValue({ id: PUSH_ID }),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };

  const transport: PushTransport = {
    deliver: options.transportError
      ? jest.fn().mockRejectedValue(options.transportError)
      : jest.fn().mockResolvedValue(undefined),
  };

  const logger = { raw: { info: jest.fn(), error: jest.fn() }, error: jest.fn() };

  return {
    service: new NotificationOutboxService(
      prisma as unknown as PrismaService,
      logger as unknown as AppLogger,
      transport,
    ),
    prisma,
    transport,
    logger,
  };
}

function enqueueInput() {
  return {
    establishmentId: ESTABLISHMENT_ID,
    kind: NotificationPushKind.booking_notice,
    dedupeKey: 'booking_notice:abc:created:user',
    recipientUserId: USER_ID,
    message,
  };
}

describe('NotificationOutboxService — outbox persistente', () => {
  it('sin dispositivos activos guarda el push como skipped_no_device', async () => {
    const { service, prisma } = buildService();

    const status = await service.enqueue(
      prisma as unknown as Parameters<typeof service.enqueue>[0],
      enqueueInput(),
    );

    expect(prisma.notificationDevice.count).toHaveBeenCalledWith({
      where: { userId: USER_ID, revokedAt: null },
    });
    expect(prisma.notificationPush.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        establishmentId: ESTABLISHMENT_ID,
        kind: NotificationPushKind.booking_notice,
        dedupeKey: 'booking_notice:abc:created:user',
        recipientUserId: USER_ID,
        status: NotificationPushStatus.skipped_no_device,
      }),
    });
    expect(status).toBe(NotificationPushStatus.skipped_no_device);
  });

  it('con dispositivo activo encola el push como pendiente', async () => {
    const { service, prisma } = buildService();
    prisma.notificationDevice.count.mockResolvedValue(1);

    const status = await service.enqueue(
      prisma as unknown as Parameters<typeof service.enqueue>[0],
      enqueueInput(),
    );

    expect(prisma.notificationPush.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: NotificationPushStatus.pending }),
    });
    expect(status).toBe(NotificationPushStatus.pending);
  });

  it('un dedupeKey repetido no duplica ni propaga la violación de unicidad', async () => {
    const { service, prisma } = buildService();
    prisma.notificationPush.create.mockRejectedValue({ code: '23505' });

    await expect(
      service.enqueue(
        prisma as unknown as Parameters<typeof service.enqueue>[0],
        enqueueInput(),
      ),
    ).resolves.toBe(NotificationPushStatus.skipped_no_device);
  });

  it('solo toma filas pendientes vencidas y las entrega al transporte', async () => {
    const { service, prisma, transport } = buildService();
    const now = new Date('2026-12-13T12:00:00.000Z');
    prisma.notificationPush.findMany.mockResolvedValue([
      { id: PUSH_ID, recipientUserId: USER_ID, payload: message, attempts: 0 },
    ]);
    prisma.notificationDevice.findMany.mockResolvedValue([
      { token: 'token-1', platform: 'android' },
    ]);

    const summary = await service.dispatchPending(now);

    expect(prisma.notificationPush.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: NotificationPushStatus.pending,
          OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
        },
      }),
    );
    expect(transport.deliver).toHaveBeenCalledWith(message, [
      { token: 'token-1', platform: 'android' },
    ]);
    expect(prisma.notificationPush.updateMany).toHaveBeenCalledWith({
      where: { id: PUSH_ID, status: NotificationPushStatus.pending },
      data: expect.objectContaining({
        status: NotificationPushStatus.sent,
        sentAt: now,
        attempts: { increment: 1 },
      }),
    });
    expect(summary).toEqual({
      sent: 1,
      skippedNoDevice: 0,
      retried: 0,
      failed: 0,
    });
  });

  it('un destinatario sin dispositivo pasa a skipped_no_device sin llamar al transporte', async () => {
    const { service, prisma, transport } = buildService();
    prisma.notificationPush.findMany.mockResolvedValue([
      { id: PUSH_ID, recipientUserId: USER_ID, payload: message, attempts: 0 },
    ]);

    const summary = await service.dispatchPending();

    expect(transport.deliver).not.toHaveBeenCalled();
    expect(prisma.notificationPush.updateMany).toHaveBeenCalledWith({
      where: { id: PUSH_ID, status: NotificationPushStatus.pending },
      data: expect.objectContaining({
        status: NotificationPushStatus.skipped_no_device,
        failureReason: 'NO_DEVICE',
      }),
    });
    expect(summary.skippedNoDevice).toBe(1);
  });

  it('un fallo del transporte se reintenta con backoff sin perder la fila', async () => {
    const { service, prisma } = buildService({ transportError: new Error('boom') });
    const now = new Date('2026-12-13T12:00:00.000Z');
    prisma.notificationPush.findMany.mockResolvedValue([
      { id: PUSH_ID, recipientUserId: USER_ID, payload: message, attempts: 0 },
    ]);
    prisma.notificationDevice.findMany.mockResolvedValue([
      { token: 'token-1', platform: 'ios' },
    ]);

    const summary = await service.dispatchPending(now);

    expect(prisma.notificationPush.updateMany).toHaveBeenCalledWith({
      where: { id: PUSH_ID, status: NotificationPushStatus.pending },
      data: {
        status: NotificationPushStatus.pending,
        attempts: 1,
        failureReason: 'Error',
        nextAttemptAt: new Date(now.getTime() + retryDelayMs(1)),
      },
    });
    expect(summary.retried).toBe(1);
  });

  it('agotados los intentos marca la fila como failed', async () => {
    const { service, prisma } = buildService({ transportError: new Error('boom') });
    prisma.notificationPush.findMany.mockResolvedValue([
      {
        id: PUSH_ID,
        recipientUserId: USER_ID,
        payload: message,
        attempts: MAX_PUSH_ATTEMPTS - 1,
      },
    ]);
    prisma.notificationDevice.findMany.mockResolvedValue([
      { token: 'token-1', platform: 'ios' },
    ]);

    const summary = await service.dispatchPending();

    expect(prisma.notificationPush.updateMany).toHaveBeenCalledWith({
      where: { id: PUSH_ID, status: NotificationPushStatus.pending },
      data: {
        status: NotificationPushStatus.failed,
        attempts: MAX_PUSH_ATTEMPTS,
        failureReason: 'Error',
        nextAttemptAt: null,
      },
    });
    expect(summary.failed).toBe(1);
  });

  it('el backoff crece y queda acotado a 30 minutos', () => {
    expect(retryDelayMs(1)).toBe(60_000);
    expect(retryDelayMs(2)).toBe(120_000);
    expect(retryDelayMs(10)).toBe(30 * 60_000);
  });
});
