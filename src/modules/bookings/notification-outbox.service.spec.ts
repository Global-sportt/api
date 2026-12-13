import {
  NotificationPushKind,
  NotificationPushStatus,
} from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  MAX_PUSH_ATTEMPTS,
  NotificationOutboxService,
  OUTBOX_CLAIM_LEASE_MS,
  retryDelayMs,
  type PushTransport,
} from './notification-outbox.service';

const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const PUSH_ID = '99999999-9999-4999-8999-999999999999';

interface PrismaMock {
  notificationDevice: { count: jest.Mock; findMany: jest.Mock };
  notificationPush: {
    createMany: jest.Mock;
    findMany: jest.Mock;
    updateMany: jest.Mock;
  };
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
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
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
    expect(prisma.notificationPush.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          establishmentId: ESTABLISHMENT_ID,
          kind: NotificationPushKind.booking_notice,
          dedupeKey: 'booking_notice:abc:created:user',
          recipientUserId: USER_ID,
          status: NotificationPushStatus.skipped_no_device,
        }),
      ],
      skipDuplicates: true,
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

    expect(prisma.notificationPush.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ status: NotificationPushStatus.pending }),
      ],
      skipDuplicates: true,
    });
    expect(status).toBe(NotificationPushStatus.pending);
  });

  it('un dedupeKey repetido no duplica: ON CONFLICT DO NOTHING deja la transacción viva', async () => {
    const { service, prisma, logger } = buildService();
    prisma.notificationPush.createMany.mockResolvedValue({ count: 0 });

    await expect(
      service.enqueue(
        prisma as unknown as Parameters<typeof service.enqueue>[0],
        enqueueInput(),
      ),
    ).resolves.toBe(NotificationPushStatus.skipped_no_device);

    // No hay `create` que falle dentro de la transacción compartida: la
    // deduplicación la resuelve la base y el llamador puede seguir escribiendo.
    expect(prisma.notificationPush.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
    expect(logger.raw.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'notification_push.enqueued',
        deduplicated: true,
      }),
      'notification_push_enqueued',
    );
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
    expect(prisma.notificationPush.updateMany).toHaveBeenNthCalledWith(1, {
      where: {
        id: PUSH_ID,
        status: NotificationPushStatus.pending,
        attempts: 0,
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      data: {
        attempts: 1,
        nextAttemptAt: new Date(now.getTime() + OUTBOX_CLAIM_LEASE_MS),
      },
    });
    expect(prisma.notificationPush.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: PUSH_ID, status: NotificationPushStatus.pending },
      data: expect.objectContaining({
        status: NotificationPushStatus.sent,
        sentAt: now,
      }),
    });
    expect(summary).toEqual({
      sent: 1,
      skippedNoDevice: 0,
      skippedBusy: 0,
      retried: 0,
      failed: 0,
    });
  });

  it('dos despachos concurrentes entregan el push una sola vez', async () => {
    const { service, prisma, transport } = buildService();
    prisma.notificationPush.findMany.mockResolvedValue([
      { id: PUSH_ID, recipientUserId: USER_ID, payload: message, attempts: 0 },
    ]);
    prisma.notificationDevice.findMany.mockResolvedValue([
      { token: 'token-1', platform: 'android' },
    ]);
    // El otro despachador ya reclamó la fila: el UPDATE optimista no encuentra
    // el `attempts` leído y no afecta ninguna fila.
    prisma.notificationPush.updateMany.mockResolvedValueOnce({ count: 0 });

    const summary = await service.dispatchPending(new Date());

    expect(transport.deliver).not.toHaveBeenCalled();
    expect(summary.skippedBusy).toBe(1);
    expect(summary.sent).toBe(0);
  });

  it('un destinatario sin dispositivo pasa a skipped_no_device sin llamar al transporte', async () => {
    const { service, prisma, transport } = buildService();
    prisma.notificationPush.findMany.mockResolvedValue([
      { id: PUSH_ID, recipientUserId: USER_ID, payload: message, attempts: 0 },
    ]);

    const summary = await service.dispatchPending();

    expect(transport.deliver).not.toHaveBeenCalled();
    expect(prisma.notificationPush.updateMany).toHaveBeenLastCalledWith({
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
