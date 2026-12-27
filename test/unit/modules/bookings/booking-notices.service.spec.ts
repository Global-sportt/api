import {
  BookingNoticeDeliveryStatus,
  BookingNoticeKind,
  BookingNoticeRecipientRole,
  BookingNoticeStatus,
  BookingStatus,
  PaymentMethod,
} from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  BookingNoticesService,
} from '@/modules/bookings/booking-notices.service';
import {
  NOTICE_NO_RECIPIENTS,
  NOTICE_RETRY_DELAY_MS,
} from '@/modules/bookings/booking-notice-persistence';
import type {
  ListBookingNoticesQueryDto,
} from '@/modules/bookings/dto/list-booking-notices-query.dto';
import type {
  NotificationOutboxService,
} from '@/modules/bookings/notification-outbox.service';

const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_ESTABLISHMENT_ID = '99999999-9999-4999-8999-999999999999';
const BOOKING_ID = '55555555-5555-4555-8555-555555555555';
const NOTICE_ID = '66666666-6666-4666-8666-666666666666';
const SPACE_ID = '44444444-4444-4444-8444-444444444444';
const PLAYER_ID = '11111111-1111-4111-8111-111111111111';
const STAFF_ID = '22222222-2222-4222-8222-222222222222';
const OWNER_ID = '77777777-7777-4777-8777-777777777777';

type NoticeDelegate = {
  createMany: jest.Mock;
  findUniqueOrThrow: jest.Mock;
  findMany: jest.Mock;
  updateMany: jest.Mock;
};

interface PrismaMock {
  booking: { findUnique: jest.Mock };
  membership: { findMany: jest.Mock };
  bookingNotice: NoticeDelegate;
  bookingNoticeDelivery: {
    createMany: jest.Mock;
    findFirst: jest.Mock;
    findUnique: jest.Mock;
    updateMany: jest.Mock;
  };
  notificationDevice: { count: jest.Mock };
  notificationPush: { create: jest.Mock };
  $transaction: jest.Mock;
}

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

function membership(userId: string, systemKey: string) {
  return { userId, groups: [{ group: { systemKey } }] };
}

function buildService() {
  const prisma: PrismaMock = {
    booking: { findUnique: jest.fn() },
    membership: { findMany: jest.fn().mockResolvedValue([]) },
    bookingNotice: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ id: NOTICE_ID, status: BookingNoticeStatus.delivered }),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    bookingNoticeDelivery: {
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    notificationDevice: { count: jest.fn().mockResolvedValue(0) },
    notificationPush: { create: jest.fn().mockResolvedValue({ id: 'push' }) },
    $transaction: jest.fn(),
  };

  // La `tx` comparte los mismos dobles: así una escritura dentro de la
  // transacción es observable desde el test.
  const tx = {
    booking: { findUnique: prisma.booking.findUnique },
    membership: { findMany: prisma.membership.findMany },
    bookingNotice: prisma.bookingNotice,
    bookingNoticeDelivery: prisma.bookingNoticeDelivery,
    notificationDevice: prisma.notificationDevice,
    notificationPush: prisma.notificationPush,
  };

  prisma.$transaction.mockImplementation(
    async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
  );

  const outbox = { enqueue: jest.fn().mockResolvedValue('pending') };
  const logger = { raw: { info: jest.fn(), error: jest.fn() } };

  return {
    service: new BookingNoticesService(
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

function deliveredDeliveryData(prisma: PrismaMock) {
  return prisma.bookingNoticeDelivery.createMany.mock.calls[0][0].data as Array<{
    noticeId: string;
    recipientUserId: string;
    recipientRole: string;
  }>;
}

function enqueuedPush(outbox: { enqueue: jest.Mock }, index = 0) {
  return outbox.enqueue.mock.calls[index][1] as {
    dedupeKey: string;
    recipientUserId: string;
    message: { title: string; body: string; data: Record<string, unknown> };
  };
}

describe('BookingNoticesService — avisos creados y cancelados', () => {
  it('notifica al Administrador siempre y al Dueño con la opción activa', async () => {
    const { service, prisma, logger } = buildService();
    prisma.booking.findUnique.mockResolvedValue(
      booking({
        establishment: {
          name: 'Sede Norte',
          notifyOwnerOnBooking: true,
          timezone: 'America/Bogota',
        },
      }),
    );
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
      membership(OWNER_ID, 'establishment:owner'),
    ]);

    await service.createForBooking(BOOKING_ID);

    expect(prisma.bookingNotice.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          establishmentId: ESTABLISHMENT_ID,
          bookingId: BOOKING_ID,
          kind: BookingNoticeKind.created,
          status: BookingNoticeStatus.delivered,
          attempts: 1,
        }),
      ],
      skipDuplicates: true,
    });
    expect(deliveredDeliveryData(prisma)).toEqual([
      expect.objectContaining({
        noticeId: NOTICE_ID,
        recipientUserId: STAFF_ID,
        recipientRole: BookingNoticeRecipientRole.staff,
      }),
      expect.objectContaining({
        recipientUserId: OWNER_ID,
        recipientRole: BookingNoticeRecipientRole.owner,
      }),
    ]);
    expect(logger.raw.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'booking_notice.created',
        kind: BookingNoticeKind.created,
        recipients: 2,
      }),
      'booking_notice_created',
    );
  });

  it('con la opción apagada el Dueño no queda en destinatarios', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
      membership(OWNER_ID, 'establishment:owner'),
    ]);

    await service.createForBooking(BOOKING_ID);

    expect(
      deliveredDeliveryData(prisma).map((delivery) => delivery.recipientUserId),
    ).toEqual([STAFF_ID]);
  });

  it('nunca usa al cliente que reservó como destinatario', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking({ playerId: STAFF_ID }));
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
      membership(OWNER_ID, 'establishment:owner'),
    ]);

    await service.createForBooking(BOOKING_ID);

    expect(prisma.bookingNotice.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          status: BookingNoticeStatus.failed,
          failureReason: NOTICE_NO_RECIPIENTS,
          kind: BookingNoticeKind.created,
        }),
      ],
      skipDuplicates: true,
    });
  });

  it('persiste un aviso `cancelled` distinto del `created` de la misma reserva', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);

    await service.createForBooking(BOOKING_ID, BookingNoticeKind.cancelled);

    expect(prisma.bookingNotice.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          bookingId: BOOKING_ID,
          kind: BookingNoticeKind.cancelled,
          status: BookingNoticeStatus.delivered,
        }),
      ],
      skipDuplicates: true,
    });
  });

  it('el push de creada y cancelada comparte cancha, horario, cliente, pago y enlace', async () => {
    const created = buildService();
    created.prisma.booking.findUnique.mockResolvedValue(booking());
    created.prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);
    await created.service.createForBooking(BOOKING_ID, BookingNoticeKind.created);

    const cancelled = buildService();
    cancelled.prisma.booking.findUnique.mockResolvedValue(booking());
    cancelled.prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);
    await cancelled.service.createForBooking(
      BOOKING_ID,
      BookingNoticeKind.cancelled,
    );

    const createdPush = enqueuedPush(created.outbox);
    const cancelledPush = enqueuedPush(cancelled.outbox);

    expect(createdPush.dedupeKey).toBe(
      `booking_notice:${BOOKING_ID}:created:${STAFF_ID}`,
    );
    expect(cancelledPush.dedupeKey).toBe(
      `booking_notice:${BOOKING_ID}:cancelled:${STAFF_ID}`,
    );

    expect(createdPush.message.data).toMatchObject({
      space: { id: SPACE_ID, name: 'Cancha 1' },
      schedule: {
        startsAt: '2030-01-15T14:00:00.000Z',
        timezone: 'America/Bogota',
      },
      client: { id: PLAYER_ID, displayName: 'Ana' },
      payment: { method: PaymentMethod.cash, totalMinor: '25000' },
      url: `/reservas/${BOOKING_ID}`,
    });
    expect(createdPush.message.body).toBe(cancelledPush.message.body);

    const withoutEvent = (data: Record<string, unknown>) => {
      const { event: _event, ...rest } = data;
      return rest;
    };
    expect(withoutEvent(cancelledPush.message.data)).toEqual(
      withoutEvent(createdPush.message.data),
    );
    expect(createdPush.message.data.event).toBe('reserva.creada');
    expect(cancelledPush.message.data.event).toBe('reserva.cancelada');
    expect(cancelledPush.message.title).toBe('Reserva cancelada');
  });

  it('sin dispositivo actúa como outbox: el aviso persistente igual se crea', async () => {
    const { service, prisma, outbox } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);
    outbox.enqueue.mockResolvedValue('skipped_no_device');

    await service.createForBooking(BOOKING_ID);

    expect(prisma.bookingNotice.createMany).toHaveBeenCalled();
    expect(prisma.bookingNoticeDelivery.createMany).toHaveBeenCalled();
    expect(outbox.enqueue).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        kind: 'booking_notice',
        recipientUserId: STAFF_ID,
      }),
    );
  });

  it('sin destinatarios registra el fallo con su próximo intento', async () => {
    const { service, prisma, logger } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([]);

    await service.createForBooking(BOOKING_ID);

    const data = prisma.bookingNotice.createMany.mock.calls[0][0].data[0];
    expect(data).toEqual(
      expect.objectContaining({
        status: BookingNoticeStatus.failed,
        failureReason: NOTICE_NO_RECIPIENTS,
      }),
    );
    expect((data.nextAttemptAt as Date).getTime()).toBeGreaterThan(Date.now());
    expect(logger.raw.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'booking_notice.failed',
        reason: NOTICE_NO_RECIPIENTS,
        retry: true,
      }),
      'booking_notice_failed',
    );
  });

  it('reprograma el aviso `failed` existente en lugar de insertar otro', async () => {
    const now = Date.now();
    jest.useFakeTimers({ now });
    try {
      const { service, prisma } = buildService();
      prisma.booking.findUnique.mockResolvedValue(booking());
      prisma.membership.findMany.mockResolvedValue([]);
      // La fila ya existe (unicidad `(bookingId, kind)`): el INSERT no escribe.
      prisma.bookingNotice.createMany.mockResolvedValue({ count: 0 });

      await service.createForBooking(BOOKING_ID);

      expect(prisma.bookingNotice.updateMany).toHaveBeenCalledWith({
        where: {
          bookingId: BOOKING_ID,
          kind: BookingNoticeKind.created,
          status: BookingNoticeStatus.failed,
        },
        data: {
          attempts: { increment: 1 },
          failureReason: NOTICE_NO_RECIPIENTS,
          nextAttemptAt: new Date(now + NOTICE_RETRY_DELAY_MS),
        },
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('aísla los destinatarios por establishmentId', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(
      booking({ establishmentId: OTHER_ESTABLISHMENT_ID }),
    );

    await service.createForBooking(BOOKING_ID);

    expect(prisma.membership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          establishmentId: OTHER_ESTABLISHMENT_ID,
        }),
      }),
    );
  });

  it('un aviso ya entregado no se reescribe ni se reencola', async () => {
    const { service, prisma, outbox } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);
    // La fila ya existía y estaba entregada: un reenvío no duplica nada.
    prisma.bookingNotice.createMany.mockResolvedValue({ count: 0 });
    prisma.bookingNotice.findUniqueOrThrow.mockResolvedValue({
      id: NOTICE_ID,
      status: BookingNoticeStatus.delivered,
    });

    await service.createForBooking(BOOKING_ID);

    expect(prisma.bookingNotice.updateMany).not.toHaveBeenCalled();
    expect(prisma.bookingNoticeDelivery.createMany).not.toHaveBeenCalled();
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('recupera una fila `failed` y escribe sus entregas y su push', async () => {
    const { service, prisma, outbox } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);
    prisma.bookingNotice.createMany.mockResolvedValue({ count: 0 });
    prisma.bookingNotice.findUniqueOrThrow.mockResolvedValue({
      id: NOTICE_ID,
      status: BookingNoticeStatus.failed,
    });

    await service.createForBooking(BOOKING_ID);

    expect(prisma.bookingNotice.updateMany).toHaveBeenCalledWith({
      where: { id: NOTICE_ID, status: BookingNoticeStatus.failed },
      data: {
        status: BookingNoticeStatus.delivered,
        attempts: { increment: 1 },
        failureReason: null,
        nextAttemptAt: null,
      },
    });
    expect(prisma.bookingNoticeDelivery.createMany).toHaveBeenCalled();
    expect(outbox.enqueue).toHaveBeenCalled();
  });

  it('un fallo inesperado se registra y no se propaga', async () => {
    const { service, prisma, logger } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);
    prisma.$transaction.mockRejectedValue(new Error('base no disponible'));

    await expect(service.createForBooking(BOOKING_ID)).resolves.toBeUndefined();

    expect(logger.raw.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'booking_notice.failed',
        reason: 'Error',
      }),
      'booking_notice_failed',
    );
    expect(prisma.bookingNotice.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          status: BookingNoticeStatus.failed,
          failureReason: 'Error',
        }),
      ],
      skipDuplicates: true,
    });
  });
});

describe('BookingNoticesService — aviso dentro de la transacción del estado', () => {
  it('escribe el aviso de cancelación con el cliente de la transacción', async () => {
    const { service, prisma, tx } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);

    await service.createForStatusChange(
      tx as never,
      BOOKING_ID,
      BookingStatus.cancelled,
    );

    // El llamador es dueño de la transacción: el aviso no abre otra.
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.bookingNotice.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          bookingId: BOOKING_ID,
          kind: BookingNoticeKind.cancelled,
          status: BookingNoticeStatus.delivered,
        }),
      ],
      skipDuplicates: true,
    });
    expect(prisma.bookingNoticeDelivery.createMany).toHaveBeenCalled();
  });

  it('un estado que no es cancelación no genera aviso', async () => {
    const { service, prisma, tx } = buildService();

    await service.createForStatusChange(
      tx as never,
      BOOKING_ID,
      BookingStatus.confirmed,
    );

    expect(prisma.booking.findUnique).not.toHaveBeenCalled();
    expect(prisma.bookingNotice.createMany).not.toHaveBeenCalled();
  });

  it('deja el aviso `failed` si la sede no tiene destinatarios', async () => {
    const { service, prisma, tx } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([]);

    await service.createForStatusChange(
      tx as never,
      BOOKING_ID,
      BookingStatus.cancelled,
    );

    expect(prisma.bookingNotice.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          kind: BookingNoticeKind.cancelled,
          status: BookingNoticeStatus.failed,
          failureReason: NOTICE_NO_RECIPIENTS,
        }),
      ],
      skipDuplicates: true,
    });
    expect(prisma.bookingNoticeDelivery.createMany).not.toHaveBeenCalled();
  });

  it('propaga el error: la transición se revierte con el aviso', async () => {
    const { service, prisma, tx } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);
    prisma.bookingNotice.createMany.mockRejectedValue(new Error('sin disco'));

    await expect(
      service.createForStatusChange(
        tx as never,
        BOOKING_ID,
        BookingStatus.cancelled,
      ),
    ).rejects.toThrow('sin disco');
  });
});

describe('BookingNoticesService — consulta y marcado leído del destinatario', () => {
  const row = {
    id: NOTICE_ID,
    kind: BookingNoticeKind.created,
    status: BookingNoticeStatus.delivered,
    attempts: 1,
    failureReason: null,
    nextAttemptAt: null,
    establishmentId: ESTABLISHMENT_ID,
    bookingId: BOOKING_ID,
    spaceId: SPACE_ID,
    playerId: PLAYER_ID,
    startsAt: new Date('2030-01-15T14:00:00.000Z'),
    endsAt: new Date('2030-01-15T15:00:00.000Z'),
    totalMinor: 25_000n,
    currency: 'COP',
    paymentMethod: PaymentMethod.transfer,
    createdAt: new Date('2026-11-28T12:00:00.000Z'),
    booking: {
      publicCode: 'BK0123456789ABCDEF0123',
      space: { name: 'Cancha 1' },
      player: { profile: { displayName: 'Jugador Uno' } },
    },
    deliveries: [
      {
        recipientRole: BookingNoticeRecipientRole.staff,
        status: BookingNoticeDeliveryStatus.delivered,
        readAt: null,
      },
    ],
  };

  it('lista solo los avisos entregados al destinatario, con kind, url y readAt', async () => {
    const { service, prisma } = buildService();
    prisma.bookingNotice.findMany.mockResolvedValue([row]);
    const query: ListBookingNoticesQueryDto = {};

    const [notice] = await service.listForRecipient(
      STAFF_ID,
      ESTABLISHMENT_ID,
      query,
    );

    expect(prisma.bookingNotice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          establishmentId: ESTABLISHMENT_ID,
          deliveries: {
            some: {
              recipientUserId: STAFF_ID,
              establishmentId: ESTABLISHMENT_ID,
            },
          },
        },
        take: 50,
      }),
    );
    expect(notice).toMatchObject({
      id: NOTICE_ID,
      kind: BookingNoticeKind.created,
      url: `/reservas/${BOOKING_ID}`,
      recipient: {
        role: BookingNoticeRecipientRole.staff,
        readAt: null,
      },
    });
  });

  it('con unread=true filtra las entregas sin leer', async () => {
    const { service, prisma } = buildService();
    prisma.bookingNotice.findMany.mockResolvedValue([]);

    await service.listForRecipient(STAFF_ID, ESTABLISHMENT_ID, { unread: true });

    expect(prisma.bookingNotice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          deliveries: {
            some: {
              recipientUserId: STAFF_ID,
              establishmentId: ESTABLISHMENT_ID,
              readAt: null,
            },
          },
        }),
      }),
    );
  });

  it('marca leído solo la entrega propia y devuelve el readAt', async () => {
    const { service, prisma } = buildService();
    const stored = new Date('2026-12-13T14:05:00.000Z');
    prisma.bookingNoticeDelivery.findFirst.mockResolvedValue({
      id: 'delivery-1',
      readAt: null,
    });
    prisma.bookingNoticeDelivery.findUnique.mockResolvedValue({
      readAt: stored,
    });

    const result = await service.markRead(
      STAFF_ID,
      ESTABLISHMENT_ID,
      NOTICE_ID,
    );

    expect(prisma.bookingNoticeDelivery.findFirst).toHaveBeenCalledWith({
      where: {
        noticeId: NOTICE_ID,
        recipientUserId: STAFF_ID,
        establishmentId: ESTABLISHMENT_ID,
      },
      select: { id: true, readAt: true },
    });
    expect(prisma.bookingNoticeDelivery.updateMany).toHaveBeenCalledWith({
      where: { id: 'delivery-1', readAt: null },
      data: { readAt: expect.any(Date) },
    });
    expect(result).toEqual({
      noticeId: NOTICE_ID,
      readAt: '2026-12-13T14:05:00.000Z',
    });
  });

  it('repetir la marca es idempotente y conserva el primer readAt', async () => {
    const { service, prisma } = buildService();
    const stored = new Date('2026-12-13T14:05:00.000Z');
    prisma.bookingNoticeDelivery.findFirst.mockResolvedValue({
      id: 'delivery-1',
      readAt: stored,
    });

    const result = await service.markRead(
      STAFF_ID,
      ESTABLISHMENT_ID,
      NOTICE_ID,
    );

    expect(prisma.bookingNoticeDelivery.updateMany).not.toHaveBeenCalled();
    expect(result.readAt).toBe('2026-12-13T14:05:00.000Z');
  });

  it('un aviso ajeno responde 404 NOTICE_NOT_FOUND', async () => {
    const { service } = buildService();

    await expect(
      service.markRead(STAFF_ID, ESTABLISHMENT_ID, NOTICE_ID),
    ).rejects.toMatchObject({ code: 'NOTICE_NOT_FOUND', status: 404 });
  });
});

describe('BookingNoticesService — orden de destinatarios', () => {
  it('ordena staff antes que owner y por userId dentro de cada rol', async () => {
    const staffA = '22222222-2222-4222-8222-22222222222a';
    const staffB = '22222222-2222-4222-8222-22222222222b';
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(
      booking({
        establishment: {
          name: 'Sede Norte',
          timezone: 'America/Bogota',
          notifyOwnerOnBooking: true,
        },
      }),
    );
    prisma.membership.findMany.mockResolvedValue([
      membership(OWNER_ID, 'establishment:owner'),
      membership(staffB, 'establishment:staff'),
      membership(staffA, 'establishment:staff'),
    ]);

    await service.createForBooking(BOOKING_ID);

    const data = deliveredDeliveryData(prisma);
    expect(data.map((delivery) => delivery.recipientUserId)).toEqual([
      staffA,
      staffB,
      OWNER_ID,
    ]);
    expect(data.map((delivery) => delivery.recipientRole)).toEqual([
      BookingNoticeRecipientRole.staff,
      BookingNoticeRecipientRole.staff,
      BookingNoticeRecipientRole.owner,
    ]);
  });

  it('prioriza el rol sobre el orden alfabético de los userId', async () => {
    // Sin la rama por rol, este fixture ordenaría al owner primero por userId.
    const earlyOwner = '00000000-0000-4000-8000-000000000001';
    const lateStaff = '99999999-9999-4999-8999-999999999999';
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(
      booking({
        establishment: {
          name: 'Sede Norte',
          timezone: 'America/Bogota',
          notifyOwnerOnBooking: true,
        },
      }),
    );
    prisma.membership.findMany.mockResolvedValue([
      membership(earlyOwner, 'establishment:owner'),
      membership(lateStaff, 'establishment:staff'),
    ]);

    await service.createForBooking(BOOKING_ID);

    const data = deliveredDeliveryData(prisma);
    expect(data.map((delivery) => delivery.recipientUserId)).toEqual([
      lateStaff,
      earlyOwner,
    ]);
    expect(data.map((delivery) => delivery.recipientRole)).toEqual([
      BookingNoticeRecipientRole.staff,
      BookingNoticeRecipientRole.owner,
    ]);
  });
});
