import {
  BookingNoticeRecipientRole,
  EstablishmentNoticeKind,
  MembershipStatus,
} from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  DAY_CLOSED_EVENT,
  DAY_CLOSE_NOTICES_DEFAULT_LIMIT,
  EstablishmentNoticesService,
  dayCloseUrl,
  type NoticeClient,
} from '@/modules/bookings/establishment-notices.service';
import type {
  NotificationOutboxService,
} from '@/modules/bookings/notification-outbox.service';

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
    membership: { findMany: jest.fn().mockResolvedValue([]) },
    establishmentNotice: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    notificationDevice: { count: jest.fn().mockResolvedValue(0) },
    notificationPush: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };

  const prisma = {
    membership: { findMany: jest.fn().mockResolvedValue([]) },
    establishmentNotice: {
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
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
    const { service, prisma, outbox } = buildService();
    prisma.membership.findMany.mockResolvedValue([{ userId: OWNER_ID }]);

    const recipients = await service.notifyDayClosed(input());

    const url = dayCloseUrl(ESTABLISHMENT_ID, DATE);
    expect(prisma.establishmentNotice.createMany).toHaveBeenCalledWith({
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

  it('escribe aviso y push con la transacción del cierre, sin abrir otra', async () => {
    const { service, prisma, outbox } = buildService();
    const client = {
      membership: {
        findMany: jest.fn().mockResolvedValue([{ userId: OWNER_ID }]),
      },
      establishmentNotice: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      notificationDevice: { count: jest.fn().mockResolvedValue(1) },
      notificationPush: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    } as unknown as NoticeClient;

    await service.notifyDayClosed(input(), client);

    expect(client.membership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ establishmentId: ESTABLISHMENT_ID }),
      }),
    );
    expect(client.establishmentNotice.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
    expect(outbox.enqueue).toHaveBeenCalledWith(
      client,
      expect.objectContaining({ kind: 'day_closed', recipientUserId: OWNER_ID }),
    );
    // El cierre ya abrió la transacción: el aviso no abre una segunda.
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.establishmentNotice.createMany).not.toHaveBeenCalled();
  });

  it('es idempotente por cierre: mismo dedupeKey con skipDuplicates en cada Dueño', async () => {
    const { service, prisma, outbox } = buildService();
    prisma.membership.findMany.mockResolvedValue([
      { userId: OWNER_ID },
      { userId: OWNER_B_ID },
    ]);

    await service.notifyDayClosed(input());
    await service.notifyDayClosed(input());

    const calls = prisma.establishmentNotice.createMany.mock.calls;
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
    const { service, prisma, logger } = buildService();

    const recipients = await service.notifyDayClosed(input());

    expect(recipients).toBe(0);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.establishmentNotice.createMany).not.toHaveBeenCalled();
    expect(logger.raw.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'establishment_notice.skipped',
        reason: 'NO_OWNER',
      }),
      'establishment_notice_skipped',
    );
  });
});

describe('EstablishmentNoticesService — bandeja de cierres', () => {
  const NOTICE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const ACTOR_ID = OWNER_ID;

  function noticeRow(overrides: Record<string, unknown> = {}) {
    return {
      id: NOTICE_ID,
      establishmentId: ESTABLISHMENT_ID,
      title: `Cierre del ${DATE}`,
      body: '12 reservas · 1 no-show · 2 canceladas · $ 540.000',
      payload: { event: DAY_CLOSED_EVENT, date: DATE },
      createdAt: new Date('2026-12-13T05:00:01.000Z'),
      ...overrides,
    };
  }

  it('filtra por destinatario actual, sede y tipo de aviso', async () => {
    const { service, prisma } = buildService();
    prisma.establishmentNotice.findMany.mockResolvedValue([noticeRow()]);

    await service.listDayClosedForRecipient(ACTOR_ID, ESTABLISHMENT_ID);

    expect(prisma.establishmentNotice.findMany).toHaveBeenCalledWith({
      where: {
        recipientUserId: ACTOR_ID,
        establishmentId: ESTABLISHMENT_ID,
        kind: EstablishmentNoticeKind.day_closed,
      },
      select: {
        id: true,
        establishmentId: true,
        title: true,
        body: true,
        payload: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: DAY_CLOSE_NOTICES_DEFAULT_LIMIT,
    });
  });

  it('mapea fecha, resumen y enlace exacto del cierre', async () => {
    const { service, prisma } = buildService();
    prisma.establishmentNotice.findMany.mockResolvedValue([noticeRow()]);

    const response = await service.listDayClosedForRecipient(
      ACTOR_ID,
      ESTABLISHMENT_ID,
    );

    expect(response).toEqual({
      items: [
        {
          id: NOTICE_ID,
          date: DATE,
          establishmentId: ESTABLISHMENT_ID,
          title: `Cierre del ${DATE}`,
          body: '12 reservas · 1 no-show · 2 canceladas · $ 540.000',
          url: `/establecimientos/${ESTABLISHMENT_ID}/cierres/${DATE}`,
          createdAt: '2026-12-13T05:00:01.000Z',
        },
      ],
    });
    expect(response.items[0]?.url).toBe(dayCloseUrl(ESTABLISHMENT_ID, DATE));
  });

  it('respeta el límite solicitado', async () => {
    const { service, prisma } = buildService();

    await service.listDayClosedForRecipient(ACTOR_ID, ESTABLISHMENT_ID, 5);

    expect(prisma.establishmentNotice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 5 }),
    );
  });

  it('deja la bandeja vacía para quien no es destinatario (staff)', async () => {
    const { service, prisma } = buildService();
    prisma.establishmentNotice.findMany.mockResolvedValue([]);

    const response = await service.listDayClosedForRecipient(
      'staff-user',
      ESTABLISHMENT_ID,
    );

    expect(response).toEqual({ items: [] });
    expect(prisma.establishmentNotice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ recipientUserId: 'staff-user' }),
      }),
    );
  });

  it('no publica un aviso con fecha corrupta', async () => {
    const { service, prisma } = buildService();
    prisma.establishmentNotice.findMany.mockResolvedValue([
      noticeRow({ payload: { event: DAY_CLOSED_EVENT, date: '12/12/2026' } }),
    ]);

    const response = await service.listDayClosedForRecipient(
      ACTOR_ID,
      ESTABLISHMENT_ID,
    );

    expect(response).toEqual({ items: [] });
  });
});
