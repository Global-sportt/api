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

  it('un miembro staff y owner recibe una sola entrega staff con el aviso al dueño apagado', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([
      {
        userId: STAFF_ID,
        groups: [
          { group: { systemKey: 'establishment:staff' } },
          { group: { systemKey: 'establishment:owner' } },
        ],
      },
    ]);

    await service.createForBooking(BOOKING_ID);

    const data = prisma.bookingNoticeDelivery.createMany.mock.calls[0][0]
      .data as Array<{ recipientUserId: string; recipientRole: string }>;
    expect(data).toEqual([
      expect.objectContaining({
        recipientUserId: STAFF_ID,
        recipientRole: BookingNoticeRecipientRole.staff,
      }),
    ]);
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

describe('BookingNoticesService — forma de las consultas y casos límite', () => {
  it('lee la reserva con los campos que copia al aviso', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);

    await service.createForBooking(BOOKING_ID);

    expect(prisma.booking.findUnique).toHaveBeenCalledWith({
      where: { id: BOOKING_ID },
      select: {
        id: true,
        establishmentId: true,
        spaceId: true,
        playerId: true,
        startsAt: true,
        endsAt: true,
        totalMinor: true,
        currency: true,
        paymentMethod: true,
        establishment: { select: { notifyOwnerOnBooking: true } },
      },
    });
    // The notice copies the booking snapshot field by field.
    expect(prisma.bookingNotice.create).toHaveBeenCalledWith({
      data: {
        establishmentId: ESTABLISHMENT_ID,
        bookingId: BOOKING_ID,
        spaceId: SPACE_ID,
        playerId: PLAYER_ID,
        startsAt: new Date('2030-01-15T14:00:00.000Z'),
        endsAt: new Date('2030-01-15T15:00:00.000Z'),
        totalMinor: 25_000n,
        currency: 'COP',
        paymentMethod: PaymentMethod.cash,
        status: BookingNoticeStatus.delivered,
        attempts: 1,
      },
      select: { id: true },
    });
  });

  it('busca solo membresías activas con grupo de staff u owner de la sede', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);

    await service.createForBooking(BOOKING_ID);

    expect(prisma.membership.findMany).toHaveBeenCalledWith({
      where: {
        establishmentId: ESTABLISHMENT_ID,
        status: MembershipStatus.active,
        groups: {
          some: {
            group: {
              establishmentId: ESTABLISHMENT_ID,
              systemKey: {
                in: ['establishment:staff', 'establishment:owner'],
              },
            },
          },
        },
      },
      select: {
        userId: true,
        groups: { select: { group: { select: { systemKey: true } } } },
      },
      orderBy: { userId: 'asc' },
    });
  });

  it('ordena staff antes que owner y por userId dentro de cada rol', async () => {
    const staffA = '22222222-2222-4222-8222-22222222222a';
    const staffB = '22222222-2222-4222-8222-22222222222b';
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(
      booking({ establishment: { notifyOwnerOnBooking: true } }),
    );
    prisma.membership.findMany.mockResolvedValue([
      membership(OWNER_ID, 'establishment:owner'),
      membership(staffB, 'establishment:staff'),
      membership(staffA, 'establishment:staff'),
    ]);

    await service.createForBooking(BOOKING_ID);

    const data = prisma.bookingNoticeDelivery.createMany.mock.calls[0][0]
      .data as Array<{ recipientUserId: string; recipientRole: string }>;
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
      booking({ establishment: { notifyOwnerOnBooking: true } }),
    );
    prisma.membership.findMany.mockResolvedValue([
      membership(earlyOwner, 'establishment:owner'),
      membership(lateStaff, 'establishment:staff'),
    ]);

    await service.createForBooking(BOOKING_ID);

    const data = prisma.bookingNoticeDelivery.createMany.mock.calls[0][0]
      .data as Array<{ recipientUserId: string; recipientRole: string }>;
    expect(data.map((delivery) => delivery.recipientUserId)).toEqual([
      lateStaff,
      earlyOwner,
    ]);
    expect(data.map((delivery) => delivery.recipientRole)).toEqual([
      BookingNoticeRecipientRole.staff,
      BookingNoticeRecipientRole.owner,
    ]);
  });

  it('programa el reintento del aviso fallido cinco minutos después', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([]);
    const before = Date.now();

    await service.createForBooking(BOOKING_ID);

    const after = Date.now();
    const data = prisma.bookingNotice.create.mock.calls[0][0].data as {
      nextAttemptAt: Date;
    };
    expect(data.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(
      before + 5 * 60_000,
    );
    expect(data.nextAttemptAt.getTime()).toBeLessThanOrEqual(
      after + 5 * 60_000,
    );
  });

  it('ignora el duplicado del aviso fallido sin reintentar el alta', async () => {
    const { service, prisma, logger } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([]);
    prisma.bookingNotice.create.mockRejectedValue({ code: '23505' });

    await expect(service.createForBooking(BOOKING_ID)).resolves.toBeUndefined();

    expect(prisma.bookingNotice.create).toHaveBeenCalledTimes(1);
    expect(prisma.bookingNoticeDelivery.createMany).not.toHaveBeenCalled();
    expect(logger.raw.error).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'NO_RECIPIENTS', retry: true }),
      'booking_notice_failed',
    );
  });

  it('no propaga ni registra un aviso duplicado', async () => {
    const { service, prisma, logger } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);
    prisma.bookingNotice.create.mockRejectedValue({ code: '23505' });

    await expect(service.createForBooking(BOOKING_ID)).resolves.toBeUndefined();

    expect(logger.raw.error).not.toHaveBeenCalled();
    expect(prisma.bookingNoticeDelivery.createMany).not.toHaveBeenCalled();
  });

  it('si la reserva desapareció al registrar el fallo, no persiste otro aviso', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findUnique
      .mockResolvedValueOnce(booking())
      .mockResolvedValueOnce(null);
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);
    prisma.bookingNotice.create.mockRejectedValue(new Error('base no disponible'));

    await expect(service.createForBooking(BOOKING_ID)).resolves.toBeUndefined();

    expect(prisma.booking.findUnique).toHaveBeenCalledTimes(2);
    expect(prisma.bookingNotice.create).toHaveBeenCalledTimes(1);
  });

  it('si el aviso de reintento también falla, el alta sigue resuelta', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findUnique.mockResolvedValue(booking());
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);
    prisma.bookingNotice.create.mockRejectedValue(new Error('base no disponible'));

    await expect(service.createForBooking(BOOKING_ID)).resolves.toBeUndefined();

    expect(prisma.bookingNotice.create).toHaveBeenCalledTimes(2);
    expect(prisma.bookingNoticeDelivery.createMany).not.toHaveBeenCalled();
  });

  it('si recargar la reserva falla al registrar el error, el alta sigue resuelta', async () => {
    const { service, prisma, logger } = buildService();
    prisma.booking.findUnique
      .mockResolvedValueOnce(booking())
      .mockRejectedValueOnce(new Error('base no disponible'));
    prisma.membership.findMany.mockResolvedValue([
      membership(STAFF_ID, 'establishment:staff'),
    ]);
    prisma.bookingNotice.create.mockRejectedValue(new Error('base no disponible'));

    await expect(service.createForBooking(BOOKING_ID)).resolves.toBeUndefined();

    expect(prisma.booking.findUnique).toHaveBeenCalledTimes(2);
    expect(prisma.bookingNotice.create).toHaveBeenCalledTimes(1);
    expect(prisma.bookingNoticeDelivery.createMany).not.toHaveBeenCalled();
    expect(logger.raw.error).toHaveBeenCalledTimes(1);
  });

  it('registra una reserva inexistente sin sede ni marca de reintento', async () => {
    const { service, prisma, logger } = buildService();
    prisma.booking.findUnique.mockResolvedValue(null);

    await service.createForBooking(BOOKING_ID);

    expect(logger.raw.error).toHaveBeenCalledWith(
      {
        event: 'booking_notice.failed',
        bookingId: BOOKING_ID,
        reason: 'BookingNotFound',
      },
      'booking_notice_failed',
    );
    expect(prisma.membership.findMany).not.toHaveBeenCalled();
  });

  it('lista con el filtro de estado y el límite pedidos', async () => {
    const { service, prisma } = buildService();
    prisma.bookingNotice.findMany.mockResolvedValue([]);

    await service.listForRecipient(STAFF_ID, ESTABLISHMENT_ID, {
      status: BookingNoticeStatus.failed,
      limit: 10,
    });

    expect(prisma.bookingNotice.findMany).toHaveBeenCalledWith({
      where: {
        establishmentId: ESTABLISHMENT_ID,
        deliveries: {
          some: { recipientUserId: STAFF_ID, establishmentId: ESTABLISHMENT_ID },
        },
        status: BookingNoticeStatus.failed,
      },
      select: {
        id: true,
        status: true,
        attempts: true,
        failureReason: true,
        nextAttemptAt: true,
        establishmentId: true,
        bookingId: true,
        spaceId: true,
        playerId: true,
        startsAt: true,
        endsAt: true,
        totalMinor: true,
        currency: true,
        paymentMethod: true,
        createdAt: true,
        booking: {
          select: {
            publicCode: true,
            space: { select: { name: true } },
            player: { select: { profile: { select: { displayName: true } } } },
          },
        },
        deliveries: {
          where: { recipientUserId: STAFF_ID },
          select: { recipientRole: true, status: true },
          take: 1,
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 10,
    });
  });

  it('expone el siguiente intento y deja el nombre en null sin perfil', async () => {
    const { service, prisma } = buildService();
    prisma.bookingNotice.findMany.mockResolvedValue([
      {
        id: NOTICE_ID,
        status: BookingNoticeStatus.failed,
        attempts: 2,
        failureReason: 'SMTP',
        nextAttemptAt: new Date('2026-12-01T12:05:00.000Z'),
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
          player: { profile: null },
        },
        deliveries: [
          {
            recipientRole: BookingNoticeRecipientRole.owner,
            status: BookingNoticeDeliveryStatus.failed,
          },
        ],
      },
    ]);

    const [notice] = await service.listForRecipient(
      STAFF_ID,
      ESTABLISHMENT_ID,
      {},
    );

    expect(notice.nextAttemptAt).toBe('2026-12-01T12:05:00.000Z');
    expect(notice.client).toEqual({ id: PLAYER_ID, displayName: null });
  });

  it('falla cerrado si la consulta devuelve un aviso sin entrega', async () => {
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
        paymentMethod: PaymentMethod.cash,
        createdAt: new Date('2026-11-28T12:00:00.000Z'),
        booking: {
          publicCode: 'BK0123456789ABCDEF0123',
          space: { name: 'Cancha 1' },
          player: { profile: { displayName: 'Jugador Uno' } },
        },
        deliveries: [],
      },
    ]);

    await expect(
      service.listForRecipient(STAFF_ID, ESTABLISHMENT_ID, {}),
    ).rejects.toThrow('Booking notice returned without a recipient delivery.');
  });
});
