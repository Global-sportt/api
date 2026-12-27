import {
  BookingStatus,
  CardPaymentStatus,
  ChatThreadKind,
  EstablishmentStatus,
  MembershipStatus,
  PaymentMethod,
} from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import type {
  BookingResponsibilityReader,
} from '@/modules/chat/booking-responsibility.reader';
import { ChatClientService } from '@/modules/chat/chat-client.service';
import {
  ChatEstablishmentService,
} from '@/modules/chat/chat-establishment.service';
import { ChatMessagingService } from '@/modules/chat/chat-messaging.service';
import { ChatMessageStore } from '@/modules/chat/chat-message.store';
import type { ChatNoticesService } from '@/modules/chat/chat-notices.service';
import { ChatService } from '@/modules/chat/chat.service';
import { ChatStore } from '@/modules/chat/chat.store';

const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_ESTABLISHMENT_ID = '99999999-9999-4999-8999-999999999999';
const PLAYER_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ADMIN_ID = '23232323-2323-4232-8232-232323232323';
const THREAD_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_THREAD_ID = '45454545-4545-4545-8545-454545454545';
const BOOKING_ID = '55555555-5555-4555-8555-555555555555';
const MESSAGE_ID = '66666666-6666-4666-8666-666666666666';
const OTHER_MESSAGE_ID = '67676767-6767-4667-8667-676767676767';

const NOW = new Date('2026-12-13T18:00:00.000Z');

function establishment(overrides: Record<string, unknown> = {}) {
  return {
    id: ESTABLISHMENT_ID,
    name: 'Sede Norte',
    timezone: 'America/Bogota',
    status: EstablishmentStatus.active,
    ...overrides,
  };
}

function clientUser(overrides: Record<string, unknown> = {}) {
  return {
    id: PLAYER_ID,
    profile: { displayName: 'Ana', avatarUrl: null },
    globalGroups: [],
    ...overrides,
  };
}

function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: BOOKING_ID,
    publicCode: 'ABC123',
    establishmentId: ESTABLISHMENT_ID,
    playerId: PLAYER_ID,
    startsAt: new Date('2026-12-20T14:00:00.000Z'),
    endsAt: new Date('2026-12-20T15:00:00.000Z'),
    status: BookingStatus.confirmed,
    paymentMethod: PaymentMethod.cash,
    totalMinor: 25_000n,
    currency: 'COP',
    space: { id: '77777777-7777-4777-8777-777777777777', name: 'Cancha 1' },
    cardPayments: [],
    ...overrides,
  };
}

function messageRow(overrides: Record<string, unknown> = {}) {
  return {
    id: MESSAGE_ID,
    threadId: THREAD_ID,
    authorUserId: PLAYER_ID,
    body: 'Hola',
    createdAt: NOW,
    author: {
      id: PLAYER_ID,
      profile: { displayName: 'Ana', avatarUrl: null },
    },
    reads: [],
    ...overrides,
  };
}

function threadRow(overrides: Record<string, unknown> = {}) {
  return {
    id: THREAD_ID,
    kind: ChatThreadKind.general,
    establishmentId: ESTABLISHMENT_ID,
    playerId: PLAYER_ID,
    bookingId: null,
    lastMessageAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    establishment: establishment(),
    player: {
      id: PLAYER_ID,
      profile: { displayName: 'Ana', avatarUrl: null },
    },
    booking: null,
    messages: [],
    ...overrides,
  };
}

function buildService() {
  const prisma = {
    establishment: { findUnique: jest.fn() },
    user: { findUnique: jest.fn() },
    membership: { findUnique: jest.fn() },
    booking: { findFirst: jest.fn() },
    chatThread: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      upsert: jest.fn(),
      update: jest.fn(),
    },
    chatMessage: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
    },
    chatMessageRead: { createMany: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  };

  prisma.$transaction.mockImplementation(
    async (callback: (tx: unknown) => Promise<unknown>) =>
      callback({
        chatMessage: { create: prisma.chatMessage.create },
        chatThread: { update: prisma.chatThread.update },
      }),
  );

  prisma.establishment.findUnique.mockResolvedValue(establishment());
  prisma.user.findUnique.mockResolvedValue(clientUser());
  prisma.membership.findUnique.mockResolvedValue(null);
  prisma.booking.findFirst.mockResolvedValue(null);
  prisma.chatThread.findFirst.mockResolvedValue(null);
  prisma.chatThread.findUnique.mockResolvedValue(null);
  prisma.chatThread.findMany.mockResolvedValue([]);
  prisma.chatThread.create.mockResolvedValue(threadRow());
  prisma.chatThread.upsert.mockResolvedValue(
    threadRow({ kind: ChatThreadKind.booking, bookingId: BOOKING_ID }),
  );
  prisma.chatThread.update.mockResolvedValue({});
  prisma.chatMessage.findMany.mockResolvedValue([]);
  prisma.chatMessage.findFirst.mockResolvedValue(null);
  prisma.chatMessage.count.mockResolvedValue(0);
  prisma.chatMessage.create.mockResolvedValue(messageRow());
  prisma.chatMessageRead.createMany.mockResolvedValue({ count: 0 });
  prisma.$queryRaw.mockResolvedValue([]);

  const notices = { notifyMessage: jest.fn().mockResolvedValue(undefined) };
  const responsibilities = {
    findResponsibleAdminIds: jest.fn().mockResolvedValue(new Map()),
  };
  const logger = { raw: { info: jest.fn(), error: jest.fn() } };

  const store = new ChatStore(
    prisma as unknown as PrismaService,
    responsibilities as unknown as BookingResponsibilityReader,
  );
  const messaging = new ChatMessagingService(
    prisma as unknown as PrismaService,
    notices as unknown as ChatNoticesService,
    logger as unknown as AppLogger,
  );
  const messages = new ChatMessageStore(prisma as unknown as PrismaService);

  return {
    service: new ChatService(
      new ChatClientService(store, messages, messaging),
      new ChatEstablishmentService(store, messages, messaging),
    ),
    prisma,
    notices,
    responsibilities,
  };
}

describe('ChatService — hilo general del cliente', () => {
  it('devuelve un hilo vacío estable sin crear nada', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findFirst.mockResolvedValueOnce(booking());

    const thread = await service.getGeneralThreadForClient(
      PLAYER_ID,
      ESTABLISHMENT_ID,
    );

    expect(thread).toMatchObject({
      id: null,
      viewer: 'client',
      kind: ChatThreadKind.general,
      status: 'open',
      readOnly: false,
      canReply: true,
      unreadCount: 0,
      messages: [],
      client: { id: PLAYER_ID, displayName: 'Ana' },
      establishment: { id: ESTABLISHMENT_ID, name: 'Sede Norte' },
      context: { bookingId: BOOKING_ID, publicCode: 'ABC123' },
    });
    expect(prisma.chatThread.create).not.toHaveBeenCalled();
  });

  it('mapea mensajes en orden ascendente y el recibo del lector', async () => {
    const { service, prisma } = buildService();
    prisma.chatThread.findFirst.mockResolvedValue(
      threadRow({
        messages: [
          messageRow({
            id: OTHER_MESSAGE_ID,
            authorUserId: ADMIN_ID,
            body: 'Buenas',
            createdAt: new Date('2026-12-13T18:05:00.000Z'),
            author: { id: ADMIN_ID, profile: { displayName: 'Luis' } },
          }),
        ],
      }),
    );
    prisma.chatMessage.findMany.mockResolvedValue([
      messageRow({
        id: OTHER_MESSAGE_ID,
        authorUserId: ADMIN_ID,
        body: 'Buenas',
        createdAt: new Date('2026-12-13T18:05:00.000Z'),
        reads: [
          {
            userId: PLAYER_ID,
            readAt: new Date('2026-12-13T18:06:00.000Z'),
          },
        ],
        author: { id: ADMIN_ID, profile: { displayName: 'Luis' } },
      }),
      messageRow({ body: 'Hola' }),
    ]);
    prisma.chatMessage.count.mockResolvedValue(1);

    const thread = await service.getGeneralThreadForClient(
      PLAYER_ID,
      ESTABLISHMENT_ID,
    );

    expect(thread.messages.map((message) => message.body)).toEqual([
      'Hola',
      'Buenas',
    ]);
    expect(thread.messages[1]).toMatchObject({
      senderRole: 'admin',
      readAt: '2026-12-13T18:06:00.000Z',
    });
    expect(thread.messages[0].readAt).toBeNull();
    expect(thread.unreadCount).toBe(1);
  });

  it('el primer mensaje crea el hilo y avisa a la sede', async () => {
    const { service, prisma, notices } = buildService();

    const message = await service.sendGeneralMessageForClient(
      PLAYER_ID,
      ESTABLISHMENT_ID,
      '  Hola, ¿hay cupo?  ',
    );

    expect(prisma.chatThread.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          establishmentId: ESTABLISHMENT_ID,
          playerId: PLAYER_ID,
          kind: ChatThreadKind.general,
        },
      }),
    );
    expect(prisma.chatMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          threadId: THREAD_ID,
          establishmentId: ESTABLISHMENT_ID,
          authorUserId: PLAYER_ID,
          body: 'Hola, ¿hay cupo?',
        },
      }),
    );
    expect(prisma.chatThread.update).toHaveBeenCalledWith({
      where: { id: THREAD_ID },
      data: { lastMessageAt: NOW },
    });
    expect(notices.notifyMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: THREAD_ID,
        authorUserId: PLAYER_ID,
        playerId: PLAYER_ID,
        kind: ChatThreadKind.general,
      }),
    );
    expect(message).toMatchObject({
      senderRole: 'client',
      body: 'Hola',
      readAt: null,
    });
  });

  it.each([['   '], ['a'.repeat(1001)]])(
    'rechaza un cuerpo inválido (%s) antes de tocar la base',
    async (body) => {
      const { service, prisma } = buildService();

      await expect(
        service.sendGeneralMessageForClient(PLAYER_ID, ESTABLISHMENT_ID, body),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(prisma.establishment.findUnique).not.toHaveBeenCalled();
    },
  );

  it('no escribe con la sede suspendida', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue(
      establishment({ status: EstablishmentStatus.suspended }),
    );

    await expect(
      service.sendGeneralMessageForClient(
        PLAYER_ID,
        ESTABLISHMENT_ID,
        'Hola',
      ),
    ).rejects.toMatchObject({ code: 'CHAT_THREAD_READ_ONLY' });
    expect(prisma.chatThread.create).not.toHaveBeenCalled();
  });
});

describe('ChatService — bandeja de la sede', () => {
  it('filtra pendientes y cuenta solo los mensajes del cliente', async () => {
    const { service, prisma } = buildService();
    prisma.chatThread.findMany.mockResolvedValue([
      threadRow({
        messages: [messageRow({ authorUserId: PLAYER_ID })],
      }),
      threadRow({
        id: OTHER_THREAD_ID,
        messages: [
          messageRow({
            id: OTHER_MESSAGE_ID,
            threadId: OTHER_THREAD_ID,
            authorUserId: ADMIN_ID,
          }),
        ],
      }),
    ]);
    prisma.chatMessage.findMany.mockResolvedValue([
      { threadId: THREAD_ID },
      { threadId: THREAD_ID },
    ]);

    const pending = await service.listThreadsForEstablishment(
      ADMIN_ID,
      ESTABLISHMENT_ID,
      'pending',
    );

    expect(pending.items).toHaveLength(1);
    expect(pending.items[0]).toMatchObject({
      id: THREAD_ID,
      viewer: 'admin',
      unreadCount: 2,
      canReply: true,
    });

    const all = await service.listThreadsForEstablishment(
      ADMIN_ID,
      ESTABLISHMENT_ID,
      'all',
    );
    expect(all.items).toHaveLength(2);
  });

  it('un hilo de otra sede no se puede abrir', async () => {
    const { service } = buildService();

    await expect(
      service.getThreadForEstablishment(
        ADMIN_ID,
        OTHER_ESTABLISHMENT_ID,
        THREAD_ID,
      ),
    ).rejects.toMatchObject({ code: 'CHAT_THREAD_NOT_FOUND' });
  });

  it('el staff no responsable consulta pero no responde el hilo de reserva', async () => {
    const { service, prisma, responsibilities } = buildService();
    prisma.chatThread.findFirst.mockResolvedValue(
      threadRow({
        kind: ChatThreadKind.booking,
        bookingId: BOOKING_ID,
        booking: booking(),
      }),
    );
    prisma.membership.findUnique.mockResolvedValue({
      status: MembershipStatus.active,
      groups: [{ group: { systemKey: 'establishment:staff' } }],
    });
    responsibilities.findResponsibleAdminIds.mockResolvedValue(
      new Map([[BOOKING_ID, OTHER_ADMIN_ID]]),
    );

    const detail = await service.getThreadForEstablishment(
      ADMIN_ID,
      ESTABLISHMENT_ID,
      THREAD_ID,
    );
    expect(detail.canReply).toBe(false);
    expect(detail.readOnly).toBe(false);

    await expect(
      service.sendReplyForEstablishment(
        ADMIN_ID,
        ESTABLISHMENT_ID,
        THREAD_ID,
        'Hola',
      ),
    ).rejects.toMatchObject({ code: 'CHAT_SEND_FORBIDDEN' });
    expect(prisma.chatMessage.create).not.toHaveBeenCalled();
  });

  it('el responsable de la reserva responde', async () => {
    const { service, prisma, responsibilities } = buildService();
    prisma.chatThread.findFirst.mockResolvedValue(
      threadRow({
        kind: ChatThreadKind.booking,
        bookingId: BOOKING_ID,
        booking: booking(),
      }),
    );
    prisma.membership.findUnique.mockResolvedValue({
      status: MembershipStatus.active,
      groups: [{ group: { systemKey: 'establishment:staff' } }],
    });
    responsibilities.findResponsibleAdminIds.mockResolvedValue(
      new Map([[BOOKING_ID, ADMIN_ID]]),
    );
    prisma.chatMessage.create.mockResolvedValue(
      messageRow({
        authorUserId: ADMIN_ID,
        author: { id: ADMIN_ID, profile: { displayName: 'Luis' } },
      }),
    );

    const message = await service.sendReplyForEstablishment(
      ADMIN_ID,
      ESTABLISHMENT_ID,
      THREAD_ID,
      'Confirmado',
    );

    expect(prisma.chatMessage.create).toHaveBeenCalled();
    expect(message.senderRole).toBe('admin');
  });

  it('el dueño responde el hilo de reserva sin ser responsable', async () => {
    const { service, prisma, responsibilities } = buildService();
    prisma.chatThread.findFirst.mockResolvedValue(
      threadRow({
        kind: ChatThreadKind.booking,
        bookingId: BOOKING_ID,
        booking: booking(),
      }),
    );
    prisma.membership.findUnique.mockResolvedValue({
      status: MembershipStatus.active,
      groups: [{ group: { systemKey: 'establishment:owner' } }],
    });
    responsibilities.findResponsibleAdminIds.mockResolvedValue(
      new Map([[BOOKING_ID, OTHER_ADMIN_ID]]),
    );
    prisma.chatMessage.create.mockResolvedValue(
      messageRow({
        authorUserId: ADMIN_ID,
        author: { id: ADMIN_ID, profile: { displayName: 'Luis' } },
      }),
    );

    await expect(
      service.sendReplyForEstablishment(
        ADMIN_ID,
        ESTABLISHMENT_ID,
        THREAD_ID,
        'Hola',
      ),
    ).resolves.toMatchObject({ senderRole: 'admin' });
  });

  it('una reserva terminada queda en solo lectura para la sede', async () => {
    const { service, prisma } = buildService();
    prisma.chatThread.findFirst.mockResolvedValue(
      threadRow({
        kind: ChatThreadKind.booking,
        bookingId: BOOKING_ID,
        booking: booking({ status: BookingStatus.cancelled }),
      }),
    );
    prisma.membership.findUnique.mockResolvedValue({
      status: MembershipStatus.active,
      groups: [{ group: { systemKey: 'establishment:owner' } }],
    });

    await expect(
      service.sendReplyForEstablishment(
        ADMIN_ID,
        ESTABLISHMENT_ID,
        THREAD_ID,
        'Hola',
      ),
    ).rejects.toMatchObject({ code: 'CHAT_THREAD_READ_ONLY' });
  });
});

describe('ChatService — chat de una reserva', () => {
  it('el cliente solo abre el chat de una reserva propia', async () => {
    const { service } = buildService();

    await expect(
      service.getBookingThreadForClient(PLAYER_ID, BOOKING_ID),
    ).rejects.toMatchObject({ code: 'CHAT_BOOKING_NOT_FOUND' });
  });

  it('devuelve el hilo de reserva vacío con su contexto', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findFirst.mockResolvedValue(booking());

    const thread = await service.getBookingThreadForClient(
      PLAYER_ID,
      BOOKING_ID,
    );

    expect(thread).toMatchObject({
      id: null,
      kind: ChatThreadKind.booking,
      viewer: 'client',
      context: {
        bookingId: BOOKING_ID,
        space: { name: 'Cancha 1' },
        startsAt: '2026-12-20T14:00:00.000Z',
        totalMinor: '25000',
        paymentStatus: 'pending',
      },
    });
    expect(prisma.chatThread.upsert).not.toHaveBeenCalled();
  });

  it('pinta cerrado el hilo vacío de una reserva terminada', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findFirst.mockResolvedValue(
      booking({ status: BookingStatus.completed }),
    );

    const thread = await service.getBookingThreadForClient(
      PLAYER_ID,
      BOOKING_ID,
    );

    expect(thread).toMatchObject({
      id: null,
      kind: ChatThreadKind.booking,
      status: 'closed',
      readOnly: true,
      canReply: false,
      closeReason: 'booking_closed',
    });
  });

  it('el primer mensaje de reserva crea el hilo único', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findFirst.mockResolvedValue(booking());

    await service.sendBookingMessageForClient(
      PLAYER_ID,
      BOOKING_ID,
      '¿Puedo llegar antes?',
    );

    expect(prisma.chatThread.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { bookingId: BOOKING_ID },
        create: expect.objectContaining({
          kind: ChatThreadKind.booking,
          bookingId: BOOKING_ID,
          playerId: PLAYER_ID,
        }),
      }),
    );
  });

  it('una reserva cancelada no admite mensajes del cliente', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findFirst.mockResolvedValue(
      booking({ status: BookingStatus.cancelled }),
    );

    await expect(
      service.sendBookingMessageForClient(PLAYER_ID, BOOKING_ID, 'Hola'),
    ).rejects.toMatchObject({ code: 'CHAT_THREAD_READ_ONLY' });
    expect(prisma.chatThread.upsert).not.toHaveBeenCalled();
  });

  it('marca leído solo hasta el mensaje indicado y es idempotente', async () => {
    const { service, prisma } = buildService();
    prisma.chatThread.findFirst.mockResolvedValue({ id: THREAD_ID });
    prisma.chatMessage.findFirst.mockResolvedValue({
      id: OTHER_MESSAGE_ID,
      createdAt: NOW,
    });
    prisma.$queryRaw.mockResolvedValue([
      { id: MESSAGE_ID },
      { id: OTHER_MESSAGE_ID },
    ]);
    prisma.chatMessage.count.mockResolvedValue(0);

    const receipt = await service.markGeneralThreadReadForClient(
      PLAYER_ID,
      ESTABLISHMENT_ID,
      OTHER_MESSAGE_ID,
    );

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.chatMessageRead.createMany).toHaveBeenCalledWith({
      data: [
        { messageId: MESSAGE_ID, userId: PLAYER_ID, readAt: expect.any(Date) },
        {
          messageId: OTHER_MESSAGE_ID,
          userId: PLAYER_ID,
          readAt: expect.any(Date),
        },
      ],
      skipDuplicates: true,
    });
    expect(receipt).toMatchObject({ threadId: THREAD_ID, unreadCount: 0 });
    expect(prisma.chatMessageRead.createMany).toHaveBeenCalledTimes(1);
  });

  it('un mensaje ajeno al hilo no se puede marcar como leído', async () => {
    const { service, prisma } = buildService();
    prisma.chatThread.findFirst.mockResolvedValue({ id: THREAD_ID });
    prisma.chatMessage.findFirst.mockResolvedValue(null);

    await expect(
      service.markGeneralThreadReadForClient(
        PLAYER_ID,
        ESTABLISHMENT_ID,
        OTHER_MESSAGE_ID,
      ),
    ).rejects.toMatchObject({ code: 'CHAT_MESSAGE_NOT_FOUND' });
  });
});

describe('ChatService — contexto de pago', () => {
  it('un pago con tarjeta aprobado se muestra como pagado', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findFirst.mockResolvedValue(
      booking({
        paymentMethod: PaymentMethod.card,
        cardPayments: [{ status: CardPaymentStatus.paid }],
      }),
    );

    const thread = await service.getBookingThreadForClient(
      PLAYER_ID,
      BOOKING_ID,
    );

    expect(thread.context?.paymentStatus).toBe('paid');
  });

  it('una reserva cancelada sin pago no requiere pago', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findFirst.mockResolvedValue(
      booking({ status: BookingStatus.cancelled }),
    );

    const thread = await service.getBookingThreadForClient(
      PLAYER_ID,
      BOOKING_ID,
    );

    expect(thread.context?.paymentStatus).toBe('not_required');
  });
});
