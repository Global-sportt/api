import {
  ChatNoticeChannel,
  ChatNoticeStatus,
  ChatThreadKind,
  MembershipStatus,
} from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import type {
  BookingResponsibilityReader,
} from '@/modules/chat/booking-responsibility.reader';
import { ChatNoticesService } from '@/modules/chat/chat-notices.service';

const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const PLAYER_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const OWNER_ID = '77777777-7777-4777-8777-777777777777';
const STAFF_ID = '88888888-8888-4888-8888-888888888888';
const THREAD_ID = '44444444-4444-4444-8444-444444444444';
const BOOKING_ID = '55555555-5555-4555-8555-555555555555';
const MESSAGE_ID = '66666666-6666-4666-8666-666666666666';

function buildService() {
  const prisma = {
    membership: { findMany: jest.fn().mockResolvedValue([]) },
    chatMessageNotice: {
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const responsibilities = {
    findResponsibleAdminIds: jest.fn().mockResolvedValue(new Map()),
  };
  const logger = { raw: { info: jest.fn(), error: jest.fn() } };

  return {
    service: new ChatNoticesService(
      prisma as unknown as PrismaService,
      responsibilities as unknown as BookingResponsibilityReader,
      logger as unknown as AppLogger,
    ),
    prisma,
    responsibilities,
    logger,
  };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    messageId: MESSAGE_ID,
    threadId: THREAD_ID,
    establishmentId: ESTABLISHMENT_ID,
    kind: ChatThreadKind.general,
    playerId: PLAYER_ID,
    bookingId: null,
    authorUserId: PLAYER_ID,
    ...overrides,
  };
}

describe('ChatNoticesService', () => {
  it('avisa al dueño y al staff por in-app y push con enlace', async () => {
    const { service, prisma } = buildService();
    prisma.membership.findMany.mockResolvedValue([
      { userId: OWNER_ID },
      { userId: STAFF_ID },
    ]);

    await service.notifyMessage(input());

    expect(prisma.membership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          establishmentId: ESTABLISHMENT_ID,
          status: MembershipStatus.active,
        }),
      }),
    );

    const rows = prisma.chatMessageNotice.createMany.mock.calls[0][0].data;
    expect(rows).toHaveLength(4);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          recipientUserId: OWNER_ID,
          channel: ChatNoticeChannel.in_app,
          link: `/chat/${THREAD_ID}`,
          status: ChatNoticeStatus.delivered,
        }),
        expect.objectContaining({
          recipientUserId: OWNER_ID,
          channel: ChatNoticeChannel.push,
        }),
        expect.objectContaining({
          recipientUserId: STAFF_ID,
          channel: ChatNoticeChannel.in_app,
        }),
        expect.objectContaining({
          recipientUserId: STAFF_ID,
          channel: ChatNoticeChannel.push,
        }),
      ]),
    );
  });

  it('en un hilo de reserva avisa solo al responsable', async () => {
    const { service, prisma, responsibilities } = buildService();
    responsibilities.findResponsibleAdminIds.mockResolvedValue(
      new Map([[BOOKING_ID, ADMIN_ID]]),
    );

    await service.notifyMessage(
      input({ kind: ChatThreadKind.booking, bookingId: BOOKING_ID }),
    );

    expect(responsibilities.findResponsibleAdminIds).toHaveBeenCalledWith(
      ESTABLISHMENT_ID,
      [BOOKING_ID],
    );
    expect(prisma.membership.findMany).not.toHaveBeenCalled();
    const rows = prisma.chatMessageNotice.createMany.mock.calls[0][0].data;
    expect(rows).toHaveLength(2);
    expect(rows.every((row: { recipientUserId: string }) => row.recipientUserId === ADMIN_ID)).toBe(true);
  });

  it('sin responsable avisa a los dueños', async () => {
    const { service, prisma } = buildService();
    prisma.membership.findMany.mockResolvedValue([{ userId: OWNER_ID }]);

    await service.notifyMessage(
      input({ kind: ChatThreadKind.booking, bookingId: BOOKING_ID }),
    );

    expect(prisma.membership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          groups: {
            some: { group: { systemKey: { in: ['establishment:owner'] } } },
          },
        }),
      }),
    );
    const rows = prisma.chatMessageNotice.createMany.mock.calls[0][0].data;
    expect(rows).toHaveLength(2);
  });

  it('cuando responde la sede avisa solo al cliente', async () => {
    const { service, prisma } = buildService();

    await service.notifyMessage(
      input({ authorUserId: ADMIN_ID, kind: ChatThreadKind.booking, bookingId: BOOKING_ID }),
    );

    expect(prisma.membership.findMany).not.toHaveBeenCalled();
    const rows = prisma.chatMessageNotice.createMany.mock.calls[0][0].data;
    expect(rows).toHaveLength(2);
    expect(rows.every((row: { recipientUserId: string }) => row.recipientUserId === PLAYER_ID)).toBe(true);
  });

  it('nunca notifica al autor', async () => {
    const { service, prisma } = buildService();
    prisma.membership.findMany.mockResolvedValue([
      { userId: ADMIN_ID },
      { userId: PLAYER_ID },
    ]);

    await service.notifyMessage(input({ authorUserId: ADMIN_ID }));

    const rows = prisma.chatMessageNotice.createMany.mock.calls[0][0].data;
    expect(rows).toHaveLength(2);
    expect(rows.every((row: { recipientUserId: string }) => row.recipientUserId === PLAYER_ID)).toBe(true);
  });

  it('un fallo del aviso no rompe el mensaje ya guardado', async () => {
    const { service, prisma, logger } = buildService();
    prisma.membership.findMany.mockResolvedValue([{ userId: OWNER_ID }]);
    prisma.chatMessageNotice.createMany.mockRejectedValue(new Error('boom'));

    await expect(service.notifyMessage(input())).resolves.toBeUndefined();
    expect(logger.raw.error).toHaveBeenCalled();
  });
});
