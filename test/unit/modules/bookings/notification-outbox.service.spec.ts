import {
  BookingReminderKind,
  BookingStatus,
  NotificationPushKind,
  NotificationPushStatus,
} from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  START_REMINDER_GRACE_MS,
} from '@/modules/bookings/booking-reminder-policy';
import {
  MAX_PUSH_ATTEMPTS,
  NotificationOutboxService,
  OUTBOX_CLAIM_LEASE_MS,
  retryDelayMs,
  type PushTransport,
} from '@/modules/bookings/notification-outbox.service';

const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const PUSH_ID = '99999999-9999-4999-8999-999999999999';
const REMINDER_ID = '66666666-6666-4666-8666-666666666666';
const NOW = new Date('2026-12-13T12:00:00.000Z');

interface PrismaMock {
  bookingReminder: { findUnique: jest.Mock };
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
    bookingReminder: {
      findUnique: jest.fn().mockResolvedValue(null),
    },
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

function reminderPushRow(overrides: Record<string, unknown> = {}) {
  return {
    id: PUSH_ID,
    kind: NotificationPushKind.booking_reminder,
    dedupeKey: `booking_reminder:${REMINDER_ID}`,
    recipientUserId: USER_ID,
    payload: message,
    attempts: 0,
    ...overrides,
  };
}

function reminderRecord(
  overrides: {
    kind?: BookingReminderKind;
    status?: BookingStatus;
    startsAt?: Date;
    playerId?: string;
  } = {},
) {
  return {
    kind: overrides.kind ?? BookingReminderKind.h3,
    booking: {
      playerId: overrides.playerId ?? USER_ID,
      status: overrides.status ?? BookingStatus.confirmed,
      startsAt: overrides.startsAt ?? new Date(NOW.getTime() + 90 * 60_000),
    },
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
      skippedStale: 0,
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

describe('NotificationOutboxService — revalidación del recordatorio al entregar', () => {
  it('una reserva cancelada no llega al transporte y cierra la fila', async () => {
    const { service, prisma, transport, logger } = buildService();
    prisma.notificationPush.findMany.mockResolvedValue([reminderPushRow()]);
    prisma.bookingReminder.findUnique.mockResolvedValue(
      reminderRecord({ status: BookingStatus.cancelled }),
    );
    prisma.notificationDevice.findMany.mockResolvedValue([
      { token: 'token-1', platform: 'android' },
    ]);

    const summary = await service.dispatchPending(NOW);

    expect(prisma.bookingReminder.findUnique).toHaveBeenCalledWith({
      where: { id: REMINDER_ID },
      select: {
        kind: true,
        booking: { select: { playerId: true, status: true, startsAt: true } },
      },
    });
    expect(transport.deliver).not.toHaveBeenCalled();
    expect(prisma.notificationPush.updateMany).toHaveBeenLastCalledWith({
      where: { id: PUSH_ID, status: NotificationPushStatus.pending },
      data: {
        status: NotificationPushStatus.skipped_stale,
        failureReason: 'BOOKING_CANCELLED',
        nextAttemptAt: null,
      },
    });
    expect(logger.raw.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'notification_push.stale',
        pushId: PUSH_ID,
        reason: 'BOOKING_CANCELLED',
      }),
      'notification_push_stale',
    );
    expect(summary).toEqual({
      sent: 0,
      skippedNoDevice: 0,
      skippedBusy: 0,
      skippedStale: 1,
      retried: 0,
      failed: 0,
    });
  });

  it('un destinatario que ya no es el cliente actual no recibe el push', async () => {
    const { service, prisma, transport } = buildService();
    prisma.notificationPush.findMany.mockResolvedValue([reminderPushRow()]);
    prisma.bookingReminder.findUnique.mockResolvedValue(
      reminderRecord({ playerId: OTHER_USER_ID }),
    );
    prisma.notificationDevice.findMany.mockResolvedValue([
      { token: 'token-1', platform: 'android' },
    ]);

    const summary = await service.dispatchPending(NOW);

    expect(transport.deliver).not.toHaveBeenCalled();
    expect(prisma.notificationPush.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: NotificationPushStatus.skipped_stale,
          failureReason: 'RECIPIENT_CHANGED',
        }),
      }),
    );
    expect(summary.skippedStale).toBe(1);
  });

  it('un recordatorio -3 h cuyo inicio ya pasó queda skipped_stale', async () => {
    const { service, prisma, transport } = buildService();
    prisma.notificationPush.findMany.mockResolvedValue([reminderPushRow()]);
    prisma.bookingReminder.findUnique.mockResolvedValue(
      reminderRecord({ startsAt: new Date(NOW.getTime() - 60_000) }),
    );

    await service.dispatchPending(NOW);

    expect(transport.deliver).not.toHaveBeenCalled();
    expect(prisma.notificationDevice.findMany).not.toHaveBeenCalled();
    expect(prisma.notificationPush.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: NotificationPushStatus.skipped_stale,
          failureReason: 'REMINDER_IN_PAST',
        }),
      }),
    );
  });

  it('el recordatorio de inicio tolera la ventana de gracia y se entrega', async () => {
    const { service, prisma, transport } = buildService();
    prisma.notificationPush.findMany.mockResolvedValue([
      reminderPushRow(),
    ]);
    prisma.bookingReminder.findUnique.mockResolvedValue(
      reminderRecord({
        kind: BookingReminderKind.start,
        startsAt: new Date(NOW.getTime() - START_REMINDER_GRACE_MS / 2),
      }),
    );
    prisma.notificationDevice.findMany.mockResolvedValue([
      { token: 'token-1', platform: 'ios' },
    ]);

    const summary = await service.dispatchPending(NOW);

    expect(transport.deliver).toHaveBeenCalledTimes(1);
    expect(summary.sent).toBe(1);
    expect(summary.skippedStale).toBe(0);
  });

  it('el recordatorio de inicio fuera de la gracia queda skipped_stale', async () => {
    const { service, prisma, transport } = buildService();
    prisma.notificationPush.findMany.mockResolvedValue([reminderPushRow()]);
    prisma.bookingReminder.findUnique.mockResolvedValue(
      reminderRecord({
        kind: BookingReminderKind.start,
        startsAt: new Date(NOW.getTime() - START_REMINDER_GRACE_MS * 2),
      }),
    );
    prisma.notificationDevice.findMany.mockResolvedValue([
      { token: 'token-1', platform: 'ios' },
    ]);

    await service.dispatchPending(NOW);

    expect(transport.deliver).not.toHaveBeenCalled();
    expect(prisma.notificationPush.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: NotificationPushStatus.skipped_stale,
          failureReason: 'REMINDER_IN_PAST',
        }),
      }),
    );
  });

  it('un recordatorio ausente cierra el push sin consultar dispositivos', async () => {
    const { service, prisma, transport } = buildService();
    prisma.notificationPush.findMany.mockResolvedValue([reminderPushRow()]);
    prisma.bookingReminder.findUnique.mockResolvedValue(null);

    const summary = await service.dispatchPending(NOW);

    expect(transport.deliver).not.toHaveBeenCalled();
    expect(prisma.notificationDevice.findMany).not.toHaveBeenCalled();
    expect(prisma.notificationPush.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: NotificationPushStatus.skipped_stale,
          failureReason: 'REMINDER_MISSING',
        }),
      }),
    );
    expect(summary.skippedStale).toBe(1);
  });

  it('un dedupeKey corrupto no consulta la base y cierra la fila', async () => {
    const { service, prisma, transport } = buildService();
    prisma.notificationPush.findMany.mockResolvedValue([
      reminderPushRow({ dedupeKey: 'booking_reminder:no-es-uuid' }),
    ]);

    await service.dispatchPending(NOW);

    expect(prisma.bookingReminder.findUnique).not.toHaveBeenCalled();
    expect(transport.deliver).not.toHaveBeenCalled();
    expect(prisma.notificationPush.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: NotificationPushStatus.skipped_stale,
          failureReason: 'REMINDER_MISSING',
        }),
      }),
    );
  });

  it('los demás tipos de push no revalidan recordatorio', async () => {
    const { service, prisma, transport } = buildService();
    prisma.notificationPush.findMany.mockResolvedValue([
      {
        id: PUSH_ID,
        kind: NotificationPushKind.booking_notice,
        dedupeKey: 'booking_notice:abc:created:user',
        recipientUserId: USER_ID,
        payload: message,
        attempts: 0,
      },
    ]);
    prisma.notificationDevice.findMany.mockResolvedValue([
      { token: 'token-1', platform: 'android' },
    ]);

    const summary = await service.dispatchPending(NOW);

    expect(prisma.bookingReminder.findUnique).not.toHaveBeenCalled();
    expect(transport.deliver).toHaveBeenCalledTimes(1);
    expect(summary.sent).toBe(1);
    expect(summary.skippedStale).toBe(0);
  });

  it('un reintento revalida: la cancelación durante el backoff no reenvía', async () => {
    const { service, prisma, transport } = buildService({
      transportError: new Error('boom'),
    });
    prisma.notificationPush.findMany.mockResolvedValue([reminderPushRow()]);
    prisma.bookingReminder.findUnique.mockResolvedValue(reminderRecord());
    prisma.notificationDevice.findMany.mockResolvedValue([
      { token: 'token-1', platform: 'android' },
    ]);

    const first = await service.dispatchPending(NOW);

    expect(first.retried).toBe(1);
    expect(transport.deliver).toHaveBeenCalledTimes(1);

    // Segundo intento, después del backoff: la reserva se canceló mientras
    // esperaba y el push no vuelve a salir.
    prisma.notificationPush.findMany.mockResolvedValue([
      reminderPushRow({ attempts: 1 }),
    ]);
    prisma.bookingReminder.findUnique.mockResolvedValue(
      reminderRecord({ status: BookingStatus.cancelled }),
    );

    const second = await service.dispatchPending(
      new Date(NOW.getTime() + 2 * 60_000),
    );

    expect(transport.deliver).toHaveBeenCalledTimes(1);
    expect(second.skippedStale).toBe(1);
    expect(second.retried).toBe(0);
    expect(prisma.notificationPush.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: NotificationPushStatus.skipped_stale,
          failureReason: 'BOOKING_CANCELLED',
        }),
      }),
    );
  });
});
