import {
  BookingNoticeDeliveryStatus,
  BookingNoticeRecipientRole,
  BookingNoticeStatus,
  MembershipStatus,
  PaymentMethod,
} from '@prisma/client';
import type { AppLogger } from '../../common/logging/app-logger.service';
import type { PrismaService } from '../../prisma/prisma.service';
import { BookingNoticesService } from './booking-notices.service';
import type { ListBookingNoticesQueryDto } from './dto/list-booking-notices-query.dto';

const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_ESTABLISHMENT_ID = '99999999-9999-4999-8999-999999999999';
const BOOKING_ID = '55555555-5555-4555-8555-555555555555';
const NOTICE_ID = '66666666-6666-4666-8666-666666666666';
const SPACE_ID = '44444444-4444-4444-8444-444444444444';
const PLAYER_ID = '11111111-1111-4111-8111-111111111111';
const STAFF_ID = '22222222-2222-4222-8222-222222222222';
const OWNER_ID = '77777777-7777-4777-8777-777777777777';

interface PrismaMock {
  booking: { findUnique: jest.Mock };
  membership: { findMany: jest.Mock };
  bookingNotice: { create: jest.Mock; findMany: jest.Mock };
  bookingNoticeDelivery: { createMany: jest.Mock };
  $transaction: jest.Mock;
}

function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: BOOKING_ID,
    establishmentId: ESTABLISHMENT_ID,
    spaceId: SPACE_ID,
    playerId: PLAYER_ID,
    startsAt: new Date('2030-01-15T14:00:00.000Z'),
    endsAt: new Date('2030-01-15T15:00:00.000Z'),
    totalMinor: 25_000n,
    currency: 'COP',
    paymentMethod: PaymentMethod.cash,
    establishment: { notifyOwnerOnBooking: false },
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
      create: jest.fn().mockResolvedValue({ id: NOTICE_ID }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    bookingNoticeDelivery: {
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    $transaction: jest.fn(),
  };

  prisma.$transaction.mockImplementation(
    async (callback: (tx: unknown) => Promise<unknown>) =>
      callback({
        bookingNotice: { create: prisma.bookingNotice.create },
        bookingNoticeDelivery: {
          createMany: prisma.bookingNoticeDelivery.createMany,
        },
      }),
  );

  const logger = { raw: { info: jest.fn(), error: jest.fn() } };

  return {
    service: new BookingNoticesService(
      prisma as unknown as PrismaService,
      logger as unknown as AppLogger,
    ),
    prisma,
    logger,
  };
}

describe('BookingNoticesService', () => {
  it('notifica al Administrador siempre y al Dueño con la opción activa', async () => {
    const { service, prisma, logger } = buildService();
    prisma.booking.findUnique.mockResolvedValue(
      booking({ establishment: { notifyOwnerOnBooking: true } }),
    );
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
      membership(OWNER_ID, 'establishment:owner'),
    ]);

    await service.createForBooking(BOOKING_ID);

    expect(prisma.membership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          establishmentId: ESTABLISHMENT_ID,
          status: MembershipStatus.active,
        }),
      }),
    );
    expect(prisma.bookingNotice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        establishmentId: ESTABLISHMENT_ID,
        bookingId: BOOKING_ID,
        spaceId: SPACE_ID,
        playerId: PLAYER_ID,
        totalMinor: 25_000n,
        currency: 'COP',
        paymentMethod: PaymentMethod.cash,
        status: BookingNoticeStatus.delivered,
        attempts: 1,
      }),
      select: { id: true },
    });
    expect(prisma.bookingNoticeDelivery.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          noticeId: NOTICE_ID,
          establishmentId: ESTABLISHMENT_ID,
          recipientUserId: STAFF_ID,
          recipientRole: BookingNoticeRecipientRole.staff,
          status: BookingNoticeDeliveryStatus.delivered,
        }),
        expect.objectContaining({
          recipientUserId: OWNER_ID,
          recipientRole: BookingNoticeRecipientRole.owner,
        }),
      ],
    });
    expect(logger.raw.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'booking_notice.created',
        recipients: 2,
        bookingId: BOOKING_ID,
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

    expect(prisma.bookingNoticeDelivery.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          recipientUserId: STAFF_ID,
          recipientRole: BookingNoticeRecipientRole.staff,
        }),
      ],
    });
  });

  it('sin Administrador y con el Dueño apagado registra el fallo para reintento', async () => {
    const { service, prisma, logger } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([
      membership(OWNER_ID, 'establishment:owner'),
    ]);

    await service.createForBooking(BOOKING_ID);

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.bookingNotice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        establishmentId: ESTABLISHMENT_ID,
        bookingId: BOOKING_ID,
        status: BookingNoticeStatus.failed,
        attempts: 1,
        failureReason: 'NO_RECIPIENTS',
        nextAttemptAt: expect.any(Date),
      }),
    });
    expect(logger.raw.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'booking_notice.failed',
        bookingId: BOOKING_ID,
        establishmentId: ESTABLISHMENT_ID,
        reason: 'NO_RECIPIENTS',
        retry: true,
      }),
      'booking_notice_failed',
    );
  });

  it('nunca usa al cliente que reservó como destinatario', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);

    await service.createForBooking(BOOKING_ID);

    const recipients = prisma.bookingNoticeDelivery.createMany.mock
      .calls[0][0].data as Array<{ recipientUserId: string }>;
    expect(recipients.map((recipient) => recipient.recipientUserId)).toEqual([
      STAFF_ID,
    ]);
    expect(recipients.some((recipient) => recipient.recipientUserId === PLAYER_ID))
      .toBe(false);
  });

  it('excluye al cliente aunque su membresía sea de Administrador', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(
      booking({ playerId: STAFF_ID }),
    );
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
      membership(OWNER_ID, 'establishment:owner'),
    ]);

    await service.createForBooking(BOOKING_ID);

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.bookingNotice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: BookingNoticeStatus.failed,
        failureReason: 'NO_RECIPIENTS',
      }),
    });
  });

  it('aísla la resolución de destinatarios por establishmentId', async () => {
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
    expect(prisma.bookingNotice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        establishmentId: OTHER_ESTABLISHMENT_ID,
        failureReason: 'NO_RECIPIENTS',
      }),
    });
  });

  it('un fallo inesperado se registra y no se propaga', async () => {
    const { service, prisma, logger } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);
    prisma.bookingNotice.create
      .mockRejectedValueOnce(new Error('base no disponible'))
      .mockRejectedValueOnce(new Error('base no disponible'));

    await expect(service.createForBooking(BOOKING_ID)).resolves.toBeUndefined();

    expect(logger.raw.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'booking_notice.failed',
        bookingId: BOOKING_ID,
        reason: 'Error',
      }),
      'booking_notice_failed',
    );
  });

  it('lista solo los avisos entregados al destinatario autenticado', async () => {
    const { service, prisma } = buildService();
    prisma.bookingNotice.findMany.mockResolvedValue([
      {
        id: NOTICE_ID,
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
          },
        ],
      },
    ]);

    const query: ListBookingNoticesQueryDto = {};
    const result = await service.listForRecipient(
      STAFF_ID,
      ESTABLISHMENT_ID,
      query,
    );

    expect(prisma.bookingNotice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          establishmentId: ESTABLISHMENT_ID,
          deliveries: {
            some: { recipientUserId: STAFF_ID, establishmentId: ESTABLISHMENT_ID },
          },
        },
        take: 50,
      }),
    );
    expect(result).toEqual([
      {
        id: NOTICE_ID,
        status: BookingNoticeStatus.delivered,
        attempts: 1,
        failureReason: null,
        nextAttemptAt: null,
        establishmentId: ESTABLISHMENT_ID,
        bookingId: BOOKING_ID,
        bookingPublicCode: 'BK0123456789ABCDEF0123',
        space: { id: SPACE_ID, name: 'Cancha 1' },
        client: { id: PLAYER_ID, displayName: 'Jugador Uno' },
        startsAt: '2030-01-15T14:00:00.000Z',
        endsAt: '2030-01-15T15:00:00.000Z',
        totalMinor: '25000',
        currency: 'COP',
        paymentMethod: PaymentMethod.transfer,
        recipient: {
          role: BookingNoticeRecipientRole.staff,
          status: BookingNoticeDeliveryStatus.delivered,
        },
        createdAt: '2026-11-28T12:00:00.000Z',
      },
    ]);
  });
});
