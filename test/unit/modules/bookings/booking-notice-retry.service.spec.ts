import {
  BookingNoticeKind,
  BookingNoticeStatus,
  PaymentMethod,
} from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  BookingNoticeRetryService,
  NOTICE_RETRY_INTERVAL_MS,
} from '@/modules/bookings/booking-notice-retry.service';
import {
  MAX_NOTICE_ATTEMPTS,
  NOTICE_NO_RECIPIENTS,
} from '@/modules/bookings/booking-notice-persistence';
import type {
  NotificationOutboxService,
} from '@/modules/bookings/notification-outbox.service';

const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const BOOKING_ID = '55555555-5555-4555-8555-555555555555';
const NOTICE_ID = '66666666-6666-4666-8666-666666666666';
const SPACE_ID = '44444444-4444-4444-8444-444444444444';
const PLAYER_ID = '11111111-1111-4111-8111-111111111111';
const STAFF_ID = '22222222-2222-4222-8222-222222222222';

const NOW = new Date('2026-12-13T18:00:00.000Z');

function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: BOOKING_ID,
    publicCode: 'BK0123456789ABCDEF0123',
    establishmentId: ESTABLISHMENT_ID,
    spaceId: SPACE_ID,
    playerId: PLAYER_ID,
    startsAt: new Date('2030-01-15T14:00:00.000Z'),
    endsAt: new Date('2030-01-15T15:00:00.000Z'),
    totalMinor: 25_000n,
    currency: 'COP',
    paymentMethod: PaymentMethod.cash,
    space: { name: 'Cancha 1' },
    player: { profile: { displayName: 'Ana' } },
    establishment: {
      name: 'Sede Norte',
      notifyOwnerOnBooking: false,
      timezone: 'America/Bogota',
    },
    ...overrides,
  };
}

function staffMembership(userId = STAFF_ID) {
  return {
    userId,
    groups: [{ group: { systemKey: 'establishment:staff' } }],
  };
}

function buildService() {
  const prisma = {
    booking: { findUnique: jest.fn().mockResolvedValue(booking()) },
    membership: {
      findMany: jest.fn().mockResolvedValue([staffMembership()]),
    },
    bookingNotice: {
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ id: NOTICE_ID, status: BookingNoticeStatus.delivered }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    bookingNoticeDelivery: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    notificationDevice: { count: jest.fn().mockResolvedValue(1) },
    notificationPush: { create: jest.fn().mockResolvedValue({ id: 'push' }) },
    $transaction: jest.fn(),
  };

  const tx = {
    booking: prisma.booking,
    membership: prisma.membership,
    bookingNotice: prisma.bookingNotice,
    bookingNoticeDelivery: prisma.bookingNoticeDelivery,
    notificationDevice: prisma.notificationDevice,
    notificationPush: prisma.notificationPush,
  };

  prisma.$transaction.mockImplementation(
    async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
  );

  const outbox = { enqueue: jest.fn().mockResolvedValue('pending') };
  const logger = {
    raw: { info: jest.fn(), error: jest.fn() },
    error: jest.fn(),
  };

  const service = new BookingNoticeRetryService(
    prisma as unknown as PrismaService,
    logger as unknown as AppLogger,
    outbox as unknown as NotificationOutboxService,
  );

  return { service, prisma, tx, outbox, logger };
}

function dueNotice(overrides: Record<string, unknown> = {}) {
  return {
    id: NOTICE_ID,
    bookingId: BOOKING_ID,
    kind: BookingNoticeKind.cancelled,
    attempts: 1,
    establishmentId: ESTABLISHMENT_ID,
    ...overrides,
  };
}

describe('BookingNoticeRetryService — consumidor de avisos `failed`', () => {
  it('solo consulta avisos `failed` con nextAttemptAt vencido', async () => {
    const { service, prisma } = buildService();
    prisma.bookingNotice.findMany.mockResolvedValue([]);

    const summary = await service.retryDue(NOW, 10);

    expect(prisma.bookingNotice.findMany).toHaveBeenCalledWith({
      where: {
        status: BookingNoticeStatus.failed,
        nextAttemptAt: { lte: NOW },
      },
      select: {
        id: true,
        bookingId: true,
        kind: true,
        attempts: true,
        establishmentId: true,
      },
      orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
      take: 10,
    });
    expect(summary).toEqual({
      recovered: 0,
      retried: 0,
      failed: 0,
      skipped: 0,
    });
  });

  it('recupera la fila: reclamo, entregas y outbox en la misma transacción', async () => {
    const { service, prisma, outbox } = buildService();
    prisma.bookingNotice.findMany.mockResolvedValue([dueNotice()]);

    const summary = await service.retryDue(NOW);

    expect(summary).toEqual({
      recovered: 1,
      retried: 0,
      failed: 0,
      skipped: 0,
    });
    // El reclamo mueve solo la fila `failed`: dos pasadas no pueden entregar dos
    // veces el mismo aviso.
    expect(prisma.bookingNotice.updateMany).toHaveBeenCalledWith({
      where: { id: NOTICE_ID, status: BookingNoticeStatus.failed },
      data: {
        status: BookingNoticeStatus.delivered,
        attempts: { increment: 1 },
        failureReason: null,
        nextAttemptAt: null,
      },
    });
    expect(prisma.bookingNoticeDelivery.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          noticeId: NOTICE_ID,
          establishmentId: ESTABLISHMENT_ID,
          recipientUserId: STAFF_ID,
        }),
      ],
      skipDuplicates: true,
    });
    expect(outbox.enqueue).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('no duplica un aviso que otro proceso ya entregó', async () => {
    const { service, prisma, outbox } = buildService();
    prisma.bookingNotice.findMany.mockResolvedValue([dueNotice()]);
    // El UPDATE condicional no mueve nada: la fila ya dejó de ser `failed`.
    prisma.bookingNotice.updateMany.mockResolvedValue({ count: 0 });

    const summary = await service.retryDue(NOW);

    expect(summary).toEqual({
      recovered: 0,
      retried: 0,
      failed: 0,
      skipped: 1,
    });
    expect(prisma.bookingNoticeDelivery.createMany).not.toHaveBeenCalled();
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('si el outbox falla deja nextAttemptAt futuro y no reintenta antes', async () => {
    const { service, prisma, outbox, logger } = buildService();
    prisma.bookingNotice.findMany.mockResolvedValue([dueNotice()]);
    outbox.enqueue.mockRejectedValue(new Error('transporte caído'));

    const summary = await service.retryDue(NOW);

    expect(summary).toEqual({
      recovered: 0,
      retried: 1,
      failed: 0,
      skipped: 0,
    });
    // El reintento respeta el backoff: la fila sigue `failed` con un
    // `nextAttemptAt` futuro, así que la próxima pasada no la recoge.
    expect(prisma.bookingNotice.updateMany).toHaveBeenLastCalledWith({
      where: { id: NOTICE_ID, status: BookingNoticeStatus.failed },
      data: {
        attempts: 2,
        failureReason: 'Error',
        nextAttemptAt: new Date(NOW.getTime() + 120_000),
      },
    });
    expect(logger.raw.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'booking_notice.retry_failed',
        attempts: 2,
        exhausted: false,
      }),
      'booking_notice_retry_failed',
    );
  });

  it('tras agotar los intentos la fila queda terminal (sin nextAttemptAt)', async () => {
    const { service, prisma, outbox } = buildService();
    prisma.bookingNotice.findMany.mockResolvedValue([
      dueNotice({ attempts: MAX_NOTICE_ATTEMPTS - 1 }),
    ]);
    outbox.enqueue.mockRejectedValue(new Error('sin disco'));

    const summary = await service.retryDue(NOW);

    expect(summary).toEqual({
      recovered: 0,
      retried: 0,
      failed: 1,
      skipped: 0,
    });
    expect(prisma.bookingNotice.updateMany).toHaveBeenLastCalledWith({
      where: { id: NOTICE_ID, status: BookingNoticeStatus.failed },
      data: {
        attempts: MAX_NOTICE_ATTEMPTS,
        failureReason: 'Error',
        nextAttemptAt: null,
      },
    });
  });

  it('sin destinatarios reprograma el aviso y lo cuenta aparte', async () => {
    const { service, prisma, outbox } = buildService();
    prisma.bookingNotice.findMany.mockResolvedValue([dueNotice()]);
    prisma.membership.findMany.mockResolvedValue([]);

    const summary = await service.retryDue(NOW);

    expect(summary).toEqual({
      recovered: 0,
      retried: 1,
      failed: 0,
      skipped: 0,
    });
    expect(prisma.bookingNotice.updateMany).toHaveBeenCalledWith({
      where: { id: NOTICE_ID, status: BookingNoticeStatus.failed },
      data: {
        attempts: 2,
        failureReason: NOTICE_NO_RECIPIENTS,
        nextAttemptAt: new Date(NOW.getTime() + 120_000),
      },
    });
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('una reserva inexistente deja el aviso terminal sin reintentos', async () => {
    const { service, prisma } = buildService();
    prisma.bookingNotice.findMany.mockResolvedValue([dueNotice()]);
    prisma.booking.findUnique.mockResolvedValue(null);

    const summary = await service.retryDue(NOW);

    expect(summary.failed).toBe(1);
    expect(prisma.bookingNotice.updateMany).toHaveBeenCalledWith({
      where: { id: NOTICE_ID, status: BookingNoticeStatus.failed },
      data: {
        attempts: { increment: 1 },
        failureReason: 'BOOKING_NOT_FOUND',
        nextAttemptAt: null,
      },
    });
  });

  it('un fallo del consumidor no impide procesar el resto de la tanda', async () => {
    const { service, prisma } = buildService();
    const other = '88888888-8888-4888-8888-888888888888';
    prisma.bookingNotice.findMany.mockResolvedValue([
      dueNotice(),
      dueNotice({ id: other }),
    ]);
    prisma.bookingNotice.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(new Error('base lenta'));

    const summary = await service.retryDue(NOW);

    expect(summary.recovered).toBe(1);
    expect(summary.retried).toBe(1);
  });

  it('arranca el temporizador del consumidor y lo limpia al destruir', () => {
    const { service } = buildService();
    const setIntervalSpy = jest
      .spyOn(global, 'setInterval')
      .mockReturnValue({ unref: jest.fn() } as unknown as ReturnType<
        typeof setInterval
      >);
    const clearIntervalSpy = jest
      .spyOn(global, 'clearInterval')
      .mockImplementation(() => undefined);

    try {
      service.onModuleInit();
      expect(setIntervalSpy).toHaveBeenCalledWith(
        expect.any(Function),
        NOTICE_RETRY_INTERVAL_MS,
      );

      service.onModuleDestroy();
      expect(clearIntervalSpy).toHaveBeenCalled();
    } finally {
      setIntervalSpy.mockRestore();
      clearIntervalSpy.mockRestore();
    }
  });
});
