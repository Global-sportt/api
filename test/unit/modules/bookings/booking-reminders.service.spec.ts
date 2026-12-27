import {
  BookingReminderKind,
  BookingReminderStatus,
  BookingStatus,
  PaymentMethod,
} from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  BookingRemindersService,
  MAX_REMINDER_ATTEMPTS,
  START_REMINDER_GRACE_MS,
} from '@/modules/bookings/booking-reminders.service';
import {
  retryDelayMs,
  type NotificationOutboxService,
} from '@/modules/bookings/notification-outbox.service';

const BOOKING_ID = '55555555-5555-4555-8555-555555555555';
const REMINDER_ID = '66666666-6666-4666-8666-666666666666';
const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const SPACE_ID = '44444444-4444-4444-8444-444444444444';
const PLAYER_ID = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-12-13T12:00:00.000Z');

interface PrismaMock {
  $transaction: jest.Mock;
  booking: { findUnique: jest.Mock };
  bookingReminder: {
    createMany: jest.Mock;
    findMany: jest.Mock;
    updateMany: jest.Mock;
  };
}

interface TransactionMock {
  $queryRaw: jest.Mock;
  bookingReminder: { updateMany: jest.Mock };
}

function buildBooking(overrides: Record<string, unknown> = {}) {
  return {
    id: BOOKING_ID,
    establishmentId: ESTABLISHMENT_ID,
    playerId: PLAYER_ID,
    status: BookingStatus.confirmed,
    startsAt: new Date('2026-12-13T17:00:00.000Z'),
    ...overrides,
  };
}

function dueBookingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: BOOKING_ID,
    publicCode: 'BK0123456789ABCDEF0123',
    spaceId: SPACE_ID,
    playerId: PLAYER_ID,
    status: BookingStatus.confirmed,
    startsAt: new Date('2026-12-13T17:00:00.000Z'),
    endsAt: new Date('2026-12-13T18:00:00.000Z'),
    totalMinor: 25_000n,
    currency: 'COP',
    paymentMethod: PaymentMethod.cash,
    space: { name: 'Cancha 1' },
    player: { profile: { displayName: 'Ana' } },
    establishment: { name: 'Sede Norte', timezone: 'America/Bogota' },
    ...overrides,
  };
}

function dueReminder(overrides: Record<string, unknown> = {}) {
  return {
    id: REMINDER_ID,
    establishmentId: ESTABLISHMENT_ID,
    bookingId: BOOKING_ID,
    playerId: PLAYER_ID,
    kind: BookingReminderKind.h3,
    scheduledAt: NOW,
    attempts: 0,
    booking: dueBookingRow(),
    ...overrides,
  };
}

function buildService(options: { enqueueError?: Error } = {}) {
  // La transacción del despacho: el mock ejecuta el callback con un cliente
  // propio para poder distinguir las escrituras que van dentro de la `tx`.
  const tx: TransactionMock = {
    $queryRaw: jest
      .fn()
      .mockResolvedValue([
        { id: BOOKING_ID, status: BookingStatus.confirmed, starts_at: dueBookingRow().startsAt },
      ]),
    bookingReminder: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };

  const prisma: PrismaMock = {
    $transaction: jest.fn((run: (client: TransactionMock) => Promise<unknown>) =>
      run(tx),
    ),
    booking: { findUnique: jest.fn() },
    bookingReminder: {
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };

  const outbox = {
    enqueue: options.enqueueError
      ? jest.fn().mockRejectedValue(options.enqueueError)
      : jest.fn().mockResolvedValue('pending'),
  };

  const logger = { raw: { info: jest.fn(), error: jest.fn() }, error: jest.fn() };

  return {
    service: new BookingRemindersService(
      prisma as unknown as PrismaService,
      logger as unknown as AppLogger,
      outbox as unknown as NotificationOutboxService,
    ),
    prisma,
    tx,
    outbox,
    logger,
  };
}

describe('BookingRemindersService — programación', () => {
  it('programa -3 h, -1 h e inicio para el cliente de la reserva', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(buildBooking());

    const result = await service.scheduleForBooking(BOOKING_ID, NOW);

    const data = prisma.bookingReminder.createMany.mock.calls[0][0].data as Array<{
      kind: BookingReminderKind;
      scheduledAt: Date;
      playerId: string;
    }>;

    expect(data.map((row) => row.kind)).toEqual([
      BookingReminderKind.h3,
      BookingReminderKind.h1,
      BookingReminderKind.start,
    ]);
    expect(data.map((row) => row.scheduledAt.toISOString())).toEqual([
      '2026-12-13T14:00:00.000Z',
      '2026-12-13T16:00:00.000Z',
      '2026-12-13T17:00:00.000Z',
    ]);
    expect(new Set(data.map((row) => row.playerId))).toEqual(new Set([PLAYER_ID]));
    expect(prisma.bookingReminder.createMany).toHaveBeenCalledWith({
      data: expect.any(Array),
      skipDuplicates: true,
    });
    expect(result.scheduled).toBe(3);
  });

  it('omite los recordatorios ya pasados', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(
      buildBooking({ startsAt: new Date('2026-12-13T12:30:00.000Z') }),
    );

    const result = await service.scheduleForBooking(BOOKING_ID, NOW);

    const data = prisma.bookingReminder.createMany.mock.calls[0][0].data as Array<{
      kind: BookingReminderKind;
    }>;
    expect(data.map((row) => row.kind)).toEqual([BookingReminderKind.start]);
    expect(result.kinds).toEqual([BookingReminderKind.start]);
  });

  it('no programa si la reserva no está confirmada o su inicio ya pasó', async () => {
    const cancelled = buildService();
    cancelled.prisma.booking.findUnique.mockResolvedValue(
      buildBooking({ status: BookingStatus.cancelled }),
    );
    await cancelled.service.scheduleForBooking(BOOKING_ID, NOW);
    expect(cancelled.prisma.bookingReminder.createMany).not.toHaveBeenCalled();

    const past = buildService();
    past.prisma.booking.findUnique.mockResolvedValue(
      buildBooking({ startsAt: new Date('2026-12-13T11:00:00.000Z') }),
    );
    const result = await past.service.scheduleForBooking(BOOKING_ID, NOW);
    expect(result.scheduled).toBe(0);
    expect(past.prisma.bookingReminder.createMany).not.toHaveBeenCalled();
  });

  it('no programa recordatorios para un hold pendiente de pago', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(
      buildBooking({ status: BookingStatus.pending_payment }),
    );

    const result = await service.scheduleForBooking(BOOKING_ID, NOW);

    expect(result.scheduled).toBe(0);
    expect(prisma.bookingReminder.createMany).not.toHaveBeenCalled();
  });

  it('la reserva inexistente no rompe la programación', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(null);

    await expect(service.scheduleForBooking(BOOKING_ID, NOW)).resolves.toEqual({
      scheduled: 0,
      kinds: [],
    });
  });
});

describe('BookingRemindersService — despacho', () => {
  it('despacha solo los recordatorios vencidos al cliente', async () => {
    const { service, prisma, tx, outbox } = buildService();
    prisma.bookingReminder.findMany.mockResolvedValue([dueReminder()]);

    const summary = await service.dispatchDue(NOW);

    expect(prisma.bookingReminder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: BookingReminderStatus.pending,
          scheduledAt: { lte: NOW },
          OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: NOW } }],
        },
      }),
    );
    expect(outbox.enqueue).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        kind: 'booking_reminder',
        dedupeKey: `booking_reminder:${REMINDER_ID}`,
        recipientUserId: PLAYER_ID,
        message: expect.objectContaining({
          data: expect.objectContaining({
            event: 'reserva.recordatorio',
            reminder: BookingReminderKind.h3,
            space: { id: SPACE_ID, name: 'Cancha 1' },
            url: `/reservas/${BOOKING_ID}`,
          }),
        }),
      }),
    );
    expect(tx.bookingReminder.updateMany).toHaveBeenCalledWith({
      where: { id: REMINDER_ID, status: BookingReminderStatus.pending },
      data: expect.objectContaining({
        status: BookingReminderStatus.sent,
        sentAt: NOW,
        attempts: { increment: 1 },
      }),
    });
    expect(summary.sent).toBe(1);
  });

  it('omite la reserva cancelada sin encolar push', async () => {
    const { service, prisma, outbox } = buildService();
    prisma.bookingReminder.findMany.mockResolvedValue([
      dueReminder({
        booking: dueBookingRow({ status: BookingStatus.cancelled }),
      }),
    ]);

    const summary = await service.dispatchDue(NOW);

    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(prisma.bookingReminder.updateMany).toHaveBeenCalledWith({
      where: { id: REMINDER_ID, status: BookingReminderStatus.pending },
      data: {
        status: BookingReminderStatus.skipped,
        failureReason: 'BOOKING_CANCELLED',
      },
    });
    expect(summary.skipped).toBe(1);
  });

  it('omite la reserva denegada (transición a cancelled)', async () => {
    const { service, prisma, outbox } = buildService();
    prisma.bookingReminder.findMany.mockResolvedValue([
      dueReminder({
        kind: BookingReminderKind.h1,
        booking: dueBookingRow({ status: BookingStatus.cancelled }),
      }),
    ]);

    await service.dispatchDue(NOW);

    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('omite un recordatorio -3 h cuyo inicio ya pasó', async () => {
    const { service, prisma, outbox } = buildService();
    prisma.bookingReminder.findMany.mockResolvedValue([
      dueReminder({
        booking: dueBookingRow({ startsAt: new Date('2026-12-13T11:00:00.000Z') }),
      }),
    ]);

    await service.dispatchDue(NOW);

    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(prisma.bookingReminder.updateMany).toHaveBeenCalledWith({
      where: { id: REMINDER_ID, status: BookingReminderStatus.pending },
      data: {
        status: BookingReminderStatus.skipped,
        failureReason: 'REMINDER_IN_PAST',
      },
    });
  });

  it('el recordatorio de inicio respeta la ventana de gracia', async () => {
    const { service, prisma, outbox } = buildService();
    prisma.bookingReminder.findMany.mockResolvedValue([
      dueReminder({
        kind: BookingReminderKind.start,
        booking: dueBookingRow({
          startsAt: new Date(NOW.getTime() - START_REMINDER_GRACE_MS / 2),
        }),
      }),
    ]);

    await service.dispatchDue(NOW);

    expect(outbox.enqueue).toHaveBeenCalled();

    const outside = buildService();
    outside.prisma.bookingReminder.findMany.mockResolvedValue([
      dueReminder({
        kind: BookingReminderKind.start,
        booking: dueBookingRow({
          startsAt: new Date(NOW.getTime() - START_REMINDER_GRACE_MS * 2),
        }),
      }),
    ]);

    await outside.service.dispatchDue(NOW);

    expect(outside.outbox.enqueue).not.toHaveBeenCalled();
  });

  it('un fallo al encolar se reintenta con backoff y sin duplicar', async () => {
    const { service, prisma } = buildService({
      enqueueError: new Error('outbox caído'),
    });
    prisma.bookingReminder.findMany.mockResolvedValue([dueReminder()]);

    const summary = await service.dispatchDue(NOW);

    expect(prisma.bookingReminder.updateMany).toHaveBeenCalledWith({
      where: { id: REMINDER_ID, status: BookingReminderStatus.pending },
      data: {
        status: BookingReminderStatus.pending,
        attempts: 1,
        failureReason: 'Error',
        nextAttemptAt: new Date(NOW.getTime() + retryDelayMs(1)),
      },
    });
    expect(summary.retried).toBe(1);
  });

  it('agotados los intentos el recordatorio queda failed', async () => {
    const { service, prisma } = buildService({
      enqueueError: new Error('outbox caído'),
    });
    prisma.bookingReminder.findMany.mockResolvedValue([
      dueReminder({ attempts: MAX_REMINDER_ATTEMPTS - 1 }),
    ]);

    const summary = await service.dispatchDue(NOW);

    expect(prisma.bookingReminder.updateMany).toHaveBeenCalledWith({
      where: { id: REMINDER_ID, status: BookingReminderStatus.pending },
      data: {
        status: BookingReminderStatus.failed,
        attempts: MAX_REMINDER_ATTEMPTS,
        failureReason: 'Error',
        nextAttemptAt: null,
      },
    });
    expect(summary.failed).toBe(1);
  });
});

describe('BookingRemindersService — entrega transaccional', () => {
  it('encola el push y persiste el envío en la misma transacción', async () => {
    const { service, prisma, tx, outbox } = buildService();
    prisma.bookingReminder.findMany.mockResolvedValue([dueReminder()]);

    await service.dispatchDue(NOW);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // El encolado recibe el cliente de la transacción, no el servicio Prisma.
    expect(outbox.enqueue.mock.calls[0][0]).toBe(tx);
    expect(tx.bookingReminder.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: BookingReminderStatus.sent }),
      }),
    );
    // Fuera de la transacción no queda ninguna escritura de entrega.
    expect(prisma.bookingReminder.updateMany).not.toHaveBeenCalled();
  });

  it('si el encolado falla no deja la entrega persistida', async () => {
    const { service, prisma, tx } = buildService({
      enqueueError: new Error('outbox caído'),
    });
    prisma.bookingReminder.findMany.mockResolvedValue([dueReminder()]);

    const summary = await service.dispatchDue(NOW);

    expect(tx.bookingReminder.updateMany).not.toHaveBeenCalled();
    expect(prisma.bookingReminder.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: BookingReminderStatus.pending,
          failureReason: 'Error',
        }),
      }),
    );
    expect(summary.retried).toBe(1);
  });

  it('revalida al despachar: una cancelación posterior al listado no envía', async () => {
    const { service, prisma, tx, outbox } = buildService();
    prisma.bookingReminder.findMany.mockResolvedValue([dueReminder()]);
    tx.$queryRaw.mockResolvedValue([
      {
        id: BOOKING_ID,
        status: BookingStatus.cancelled,
        starts_at: dueBookingRow().startsAt,
      },
    ]);

    const summary = await service.dispatchDue(NOW);

    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(tx.bookingReminder.updateMany).toHaveBeenCalledWith({
      where: { id: REMINDER_ID, status: BookingReminderStatus.pending },
      data: {
        status: BookingReminderStatus.skipped,
        failureReason: 'BOOKING_CANCELLED',
      },
    });
    expect(summary).toEqual({ sent: 0, skipped: 1, retried: 0, failed: 0 });
  });

  it('revalida el inicio: el -3 h de una reserva ya empezada se omite', async () => {
    const { service, prisma, tx, outbox } = buildService();
    prisma.bookingReminder.findMany.mockResolvedValue([dueReminder()]);
    tx.$queryRaw.mockResolvedValue([
      {
        id: BOOKING_ID,
        status: BookingStatus.confirmed,
        // La reserva se adelantó después de programar el recordatorio.
        starts_at: new Date('2026-12-13T11:00:00.000Z'),
      },
    ]);

    const summary = await service.dispatchDue(NOW);

    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(tx.bookingReminder.updateMany).toHaveBeenCalledWith({
      where: { id: REMINDER_ID, status: BookingReminderStatus.pending },
      data: {
        status: BookingReminderStatus.skipped,
        failureReason: 'REMINDER_IN_PAST',
      },
    });
    expect(summary.skipped).toBe(1);
  });

  it('una reserva que ya no existe no se envía', async () => {
    const { service, prisma, tx, outbox } = buildService();
    prisma.bookingReminder.findMany.mockResolvedValue([dueReminder()]);
    tx.$queryRaw.mockResolvedValue([]);

    const summary = await service.dispatchDue(NOW);

    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(tx.bookingReminder.updateMany).toHaveBeenCalledWith({
      where: { id: REMINDER_ID, status: BookingReminderStatus.pending },
      data: {
        status: BookingReminderStatus.skipped,
        failureReason: 'BOOKING_MISSING',
      },
    });
    expect(summary.skipped).toBe(1);
  });
});

