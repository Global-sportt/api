import {
  BookingNoticeRecipientRole,
  EstablishmentNoticeKind,
  MembershipStatus,
} from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  DAY_CLOSED_EVENT,
  EstablishmentNoticesService,
  dayCloseUrl,
} from './establishment-notices.service';
import type { NotificationOutboxService } from './notification-outbox.service';

const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const DAY_CLOSE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const OWNER_ID = '77777777-7777-4777-8777-777777777777';
const OWNER_B_ID = '77777777-7777-4777-8777-77777777777b';
const SPACE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DATE = '2026-12-12';

function input() {
  return {
    dayCloseId: DAY_CLOSE_ID,
    establishmentId: ESTABLISHMENT_ID,
    establishmentName: 'Sede Norte',
    date: DATE,
    bookingsCount: 12,
    noShowCount: 1,
    cancelledCount: 2,
    totalMinor: 540_000n,
    currency: 'COP',
    spaceTotals: [
      {
        spaceId: SPACE_A,
        bookingsCount: 6,
        noShowCount: 0,
        totalMinor: 270_000n,
      },
    ],
  };
}

function buildService() {
  const tx = {
    establishmentNotice: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    notificationDevice: { count: jest.fn().mockResolvedValue(0) },
    notificationPush: { create: jest.fn().mockResolvedValue({ id: 'push' }) },
  };

  const prisma = {
    membership: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(
      async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    ),
  };

  const outbox = { enqueue: jest.fn().mockResolvedValue('pending') };
  const logger = { raw: { info: jest.fn(), error: jest.fn() } };

  return {
    service: new EstablishmentNoticesService(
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

describe('EstablishmentNoticesService — cierre.dia_cerrado', () => {
  it('resuelve solo Dueños activos de la sede, nunca Administradores', async () => {
    const { service, prisma } = buildService();
    prisma.membership.findMany.mockResolvedValue([{ userId: OWNER_ID }]);

    await service.notifyDayClosed(input());

    expect(prisma.membership.findMany).toHaveBeenCalledWith({
      where: {
        establishmentId: ESTABLISHMENT_ID,
        status: MembershipStatus.active,
        groups: {
          some: {
            group: {
              establishmentId: ESTABLISHMENT_ID,
              systemKey: 'establishment:owner',
            },
          },
        },
      },
      select: { userId: true },
      orderBy: { userId: 'asc' },
    });
  });

  it('crea un aviso persistente con snapshot y enlace para cada Dueño', async () => {
    const { service, prisma, tx, outbox } = buildService();
    prisma.membership.findMany.mockResolvedValue([{ userId: OWNER_ID }]);

    const recipients = await service.notifyDayClosed(input());

    const url = dayCloseUrl(ESTABLISHMENT_ID, DATE);
    expect(tx.establishmentNotice.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          establishmentId: ESTABLISHMENT_ID,
          kind: EstablishmentNoticeKind.day_closed,
          dedupeKey: `day_close:${DAY_CLOSE_ID}`,
          recipientUserId: OWNER_ID,
          recipientRole: BookingNoticeRecipientRole.owner,
          url,
          payload: expect.objectContaining({
            event: DAY_CLOSED_EVENT,
            dayCloseId: DAY_CLOSE_ID,
            date: DATE,
            bookingsCount: 12,
            noShowCount: 1,
            cancelledCount: 2,
            totalMinor: '540000',
            currency: 'COP',
            spaceTotals: [
              {
                spaceId: SPACE_A,
                bookingsCount: 6,
                noShowCount: 0,
                totalMinor: '270000',
              },
            ],
            url,
          }),
        }),
      ],
      skipDuplicates: true,
    });
    expect(outbox.enqueue).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        establishmentId: ESTABLISHMENT_ID,
        kind: 'day_closed',
        dedupeKey: `day_close:${DAY_CLOSE_ID}:${OWNER_ID}`,
        recipientUserId: OWNER_ID,
        message: expect.objectContaining({
          title: `Cierre del ${DATE}`,
          data: expect.objectContaining({
            event: DAY_CLOSED_EVENT,
            url,
          }),
        }),
      }),
    );
    expect(recipients).toBe(1);
  });

  it('es idempotente por cierre: mismo dedupeKey con skipDuplicates en cada Dueño', async () => {
    const { service, prisma, tx, outbox } = buildService();
    prisma.membership.findMany.mockResolvedValue([
      { userId: OWNER_ID },
      { userId: OWNER_B_ID },
    ]);

    await service.notifyDayClosed(input());
    await service.notifyDayClosed(input());

    const calls = tx.establishmentNotice.createMany.mock.calls;
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call[0].skipDuplicates).toBe(true);
      expect(call[0].data.map((row: { dedupeKey: string }) => row.dedupeKey)).toEqual([
        `day_close:${DAY_CLOSE_ID}`,
        `day_close:${DAY_CLOSE_ID}`,
      ]);
    }

    const keys = outbox.enqueue.mock.calls.map(
      (call) => (call[1] as { dedupeKey: string }).dedupeKey,
    );
    expect(keys).toEqual([
      `day_close:${DAY_CLOSE_ID}:${OWNER_ID}`,
      `day_close:${DAY_CLOSE_ID}:${OWNER_B_ID}`,
      `day_close:${DAY_CLOSE_ID}:${OWNER_ID}`,
      `day_close:${DAY_CLOSE_ID}:${OWNER_B_ID}`,
    ]);
  });

  it('sin Dueño activo no crea aviso ni push', async () => {
    const { service, prisma, tx, logger } = buildService();

    const recipients = await service.notifyDayClosed(input());

    expect(recipients).toBe(0);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.establishmentNotice.createMany).not.toHaveBeenCalled();
    expect(logger.raw.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'establishment_notice.skipped',
        reason: 'NO_OWNER',
      }),
      'establishment_notice_skipped',
    );
  });
});
