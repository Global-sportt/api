import {
  BookingStatus,
  MembershipStatus,
  PaymentMethod,
  ShiftStatus,
} from '@prisma/client';
import { createHash } from 'node:crypto';
import { AppError } from '@/common/errors/app-error';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  ShiftsService,
  type ShiftResponse,
} from '@/modules/shifts/shifts.service';

const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '11111111-1111-4111-8111-111111111111';
const RESPONSIBLE_ID = '22222222-2222-4222-8222-222222222222';
const NEW_RESPONSIBLE_ID = '44444444-4444-4444-8444-444444444444';
const SHIFT_ID = '55555555-5555-4555-8555-555555555555';
const CLOSE_ID = 'aaaaaaaa-6666-4666-8666-666666666666';

const actor: AuthenticatedPrincipal = {
  userId: ACTOR_ID,
  sessionId: 'session-1',
  client: 'web',
};

interface ShiftRow {
  id: string;
  establishmentId: string;
  date: Date;
  startsAt: Date;
  endsAt: Date;
  status: ShiftStatus;
  responsibleUserId: string;
  openingVersion: number;
  openedAt: Date;
  openedByUserId: string;
  closedAt: Date | null;
  closedByUserId: string | null;
    openingCashMinor: bigint;
    withdrawals: Array<{
      id: string;
      amountMinor: bigint;
      withdrawnAt: Date;
      recordedByUserId: string;
      withdrawnByUserId: string | null;
      withdrawnByName: string | null;
    }>;
    closes: Array<{
    id: string;
    shiftId: string;
    establishmentId: string;
    closedAt: Date;
    closedByUserId: string;
    responsibleUserId: string;
    reopenedAt: Date | null;
    reopenedByUserId: string | null;
    bookingsCount: number;
    noShowCount: number;
    cancelledCount: number;
        totalMinor: bigint;
        adjustmentsTotalMinor: bigint;
        currency: string;
        openingCashMinor: bigint;
        cashSalesMinor: bigint;
        withdrawalsTotalMinor: bigint;
        refundsTotalMinor: bigint;
        shiftTotalMinor: bigint;
        profitMinor: bigint;
        expectedCashMinor: bigint;
        countedCashMinor: bigint | null;
        cashDifferenceMinor: bigint | null;
        paymentTotals: Array<{
      id: string;
      shiftCloseId: string;
      paymentMethod: PaymentMethod;
      bookingsCount: number;
      totalMinor: bigint;
    }>;
    adjustments: Array<{
      id: string;
      shiftCloseId: string;
      paymentMethod: PaymentMethod;
      amountMinor: bigint;
      reason: string;
    }>;
  }>;
}

function shiftRow(overrides: Partial<ShiftRow> = {}): ShiftRow {
  return {
    id: SHIFT_ID,
    establishmentId: ESTABLISHMENT_ID,
    date: new Date('2026-12-20T00:00:00.000Z'),
    startsAt: new Date('2026-12-20T15:00:00.000Z'),
    endsAt: new Date('2026-12-20T19:00:00.000Z'),
    status: ShiftStatus.open,
    responsibleUserId: RESPONSIBLE_ID,
    openingVersion: 1,
    openedAt: new Date('2026-12-20T14:50:00.000Z'),
    openedByUserId: ACTOR_ID,
    closedAt: null,
    closedByUserId: null,
    openingCashMinor: 0n,
    withdrawals: [],
    closes: [],
    ...overrides,
  };
}

function closedShiftRow(): ShiftRow {
  const closedAt = new Date('2026-12-20T19:05:00.000Z');
  return shiftRow({
    status: ShiftStatus.closed,
    closedAt,
    closedByUserId: ACTOR_ID,
    closes: [
      {
        id: CLOSE_ID,
        shiftId: SHIFT_ID,
        establishmentId: ESTABLISHMENT_ID,
        closedAt,
        closedByUserId: ACTOR_ID,
        responsibleUserId: RESPONSIBLE_ID,
        reopenedAt: null,
        reopenedByUserId: null,
        bookingsCount: 3,
        noShowCount: 1,
        cancelledCount: 1,
        totalMinor: 100_000n,
        adjustmentsTotalMinor: -2_000n,
        currency: 'COP',
        openingCashMinor: 0n,
        cashSalesMinor: 70_000n,
        withdrawalsTotalMinor: 0n,
        refundsTotalMinor: 0n,
        shiftTotalMinor: 100_000n,
        profitMinor: 100_000n,
        expectedCashMinor: 68_000n,
        countedCashMinor: 68_000n,
        cashDifferenceMinor: 0n,
        paymentTotals: [
          {
            id: '77777777-7777-4777-8777-777777777777',
            shiftCloseId: CLOSE_ID,
            paymentMethod: PaymentMethod.cash,
            bookingsCount: 2,
            totalMinor: 70_000n,
          },
          {
            id: '88888888-8888-4888-8888-888888888888',
            shiftCloseId: CLOSE_ID,
            paymentMethod: PaymentMethod.transfer,
            bookingsCount: 1,
            totalMinor: 30_000n,
          },
        ],
        adjustments: [
          {
            id: '99999999-9999-4999-8999-999999999999',
            shiftCloseId: CLOSE_ID,
            paymentMethod: PaymentMethod.cash,
            amountMinor: -2_000n,
            reason: 'Faltante de caja',
          },
        ],
      },
    ],
  });
}

interface PrismaMock {
  establishment: { findUnique: jest.Mock };
  membership: { findUnique: jest.Mock };
  booking: { findMany: jest.Mock };
  shift: {
    create: jest.Mock;
    findMany: jest.Mock;
    findFirst: jest.Mock;
    findUnique: jest.Mock;
    updateMany: jest.Mock;
  };
  shiftClose: { create: jest.Mock; findFirst: jest.Mock; update: jest.Mock };
  shiftWithdrawal: { aggregate: jest.Mock; findUnique: jest.Mock; create: jest.Mock; findMany: jest.Mock };
  shiftResponsibleChange: { create: jest.Mock };
  $queryRaw: jest.Mock;
  $transaction: jest.Mock;
}

function buildService(): {
  service: ShiftsService;
  prisma: PrismaMock;
  logger: { raw: { info: jest.Mock } };
} {
  const prisma: PrismaMock = {
    establishment: { findUnique: jest.fn() },
    membership: { findUnique: jest.fn() },
    booking: { findMany: jest.fn() },
    shift: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
    shiftClose: {
      create: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    shiftWithdrawal: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountMinor: null } }),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    shiftResponsibleChange: { create: jest.fn() },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(async (callback: (client: PrismaMock) => unknown) =>
      callback(prisma),
    ),
  };

  prisma.booking.findMany.mockResolvedValue([]);

  const logger = { raw: { info: jest.fn() } };
  const service = new ShiftsService(
    prisma as unknown as PrismaService,
    logger as unknown as AppLogger,
    { resolve: jest.fn().mockResolvedValue({}) },
    { can: jest.fn().mockResolvedValue(true), plan: jest.fn() },
  );

  return { service, prisma, logger };
}

async function expectAppError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  try {
    await promise;
    throw new Error('Se esperaba un AppError');
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).getStatus()).toBe(status);
    expect((error as AppError).getResponse()).toMatchObject({ code });
  }
}

describe('ShiftsService.open', () => {
  const dto = {
    date: '2026-12-20',
    startTime: '10:00',
    endTime: '14:00',
    responsibleUserId: RESPONSIBLE_ID,
  };

  function prime(prisma: PrismaMock): void {
    prisma.establishment.findUnique.mockResolvedValue({
      timezone: 'America/Bogota',
    });
    prisma.membership.findUnique.mockResolvedValue({
      status: MembershipStatus.active,
    });
  }

  it('revierte la apertura si falla la presentación dentro de la transacción', async () => {
    const { service, prisma, logger } = buildService();
    prime(prisma);
    const tx = {
      ...prisma,
      booking: { findMany: jest.fn().mockRejectedValue(new Error('consulta fallida')) },
    };
    prisma.$transaction.mockImplementationOnce((work: (client: PrismaMock) => unknown) => work(tx));
    prisma.shift.create.mockResolvedValue(shiftRow());
    await expect(service.open(actor, ESTABLISHMENT_ID, dto)).rejects.toThrow('consulta fallida');
    expect(prisma.booking.findMany).not.toHaveBeenCalled();
    expect(logger.raw.info).not.toHaveBeenCalled();
  });

  it('abre el turno con el intervalo local convertido a UTC', async () => {
    const { service, prisma, logger } = buildService();
    prime(prisma);
    prisma.shift.create.mockResolvedValue(shiftRow());

    const result = await service.open(actor, ESTABLISHMENT_ID, dto);

    expect(result).toMatchObject({
      id: SHIFT_ID,
      status: ShiftStatus.open,
      startsAt: '2026-12-20T15:00:00.000Z',
      endsAt: '2026-12-20T19:00:00.000Z',
      responsibleUserId: RESPONSIBLE_ID,
      openingCashMinor: '0',
    });
    expect(prisma.shift.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          establishmentId: ESTABLISHMENT_ID,
          date: new Date('2026-12-20T00:00:00.000Z'),
          responsibleUserId: RESPONSIBLE_ID,
          openedByUserId: ACTOR_ID,
          openingCashMinor: 0n,
        }),
      }),
    );
    expect(logger.raw.info).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'shift.opened', shiftId: SHIFT_ID }),
      'shift.opened',
    );
  });

  it('guarda la caja inicial declarada al abrir', async () => {
    const { service, prisma } = buildService();
    prime(prisma);
    prisma.shift.create.mockResolvedValue(shiftRow({ openingCashMinor: 5_000_000n }));

    const result = await service.open(actor, ESTABLISHMENT_ID, {
      ...dto,
      openingCashMinor: 5_000_000,
    });

    expect(result.openingCashMinor).toBe('5000000');
    expect(prisma.shift.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ openingCashMinor: 5_000_000n }),
      }),
    );
  });

  it('traduce la violación GiST (23P01) a 409 SHIFT_OVERLAP', async () => {
    const { service, prisma } = buildService();
    prime(prisma);
    prisma.shift.create.mockRejectedValue({ code: '23P01' });

    await expectAppError(
      service.open(actor, ESTABLISHMENT_ID, dto),
      409,
      'SHIFT_OVERLAP',
    );
  });

  it('exige que el responsable sea miembro activo de la sede', async () => {
    const { service, prisma } = buildService();
    prime(prisma);
    prisma.membership.findUnique.mockResolvedValue({
      status: MembershipStatus.suspended,
    });

    await expectAppError(
      service.open(actor, ESTABLISHMENT_ID, dto),
      404,
      'SHIFT_RESPONSIBLE_NOT_FOUND',
    );
    expect(prisma.shift.create).not.toHaveBeenCalled();
  });

  it('responde 404 si la sede no existe', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue(null);

    await expectAppError(
      service.open(actor, ESTABLISHMENT_ID, dto),
      404,
      'ESTABLISHMENT_NOT_FOUND',
    );
  });

  it('revierte la apertura si falla la consulta de presentación', async () => {
    const { service, prisma, logger } = buildService();
    prime(prisma);
    prisma.shift.create.mockResolvedValue(shiftRow());
    prisma.booking.findMany.mockRejectedValue(new Error('db caída'));

    await expect(service.open(actor, ESTABLISHMENT_ID, dto)).rejects.toThrow(
      'db caída',
    );
    expect(prisma.shift.create).toHaveBeenCalledTimes(1);
    // El alta se hizo dentro de la transacción y no llegó a auditarse.
    expect(logger.raw.info).not.toHaveBeenCalled();
  });
});

describe('ShiftsService.close', () => {
  it('rechaza ajustes acumulados que exceden BIGINT antes de persistir la foto', async () => {
    const { service, prisma } = buildService();
    prisma.shift.findFirst.mockResolvedValue(shiftRow());
    prisma.shift.updateMany.mockResolvedValue({ count: 1 });
    await expectAppError(service.close(actor, ESTABLISHMENT_ID, SHIFT_ID, {
      openingVersion: 1, cashSalesMinor: '0', withdrawalsTotalMinor: '0',
      countedCashMinor: 1024,
      adjustments: Array.from({ length: 1025 }, () => ({
        paymentMethod: PaymentMethod.cash, amountMinor: -Number.MAX_SAFE_INTEGER, reason: 'Ajuste',
      })),
    }), 400, 'VALIDATION_ERROR');
    expect(prisma.shiftClose.create).not.toHaveBeenCalled();
  });

  it('no confirma un conteo si el turno se reabre entre la lectura y la escritura', async () => {
    const { service, prisma } = buildService();
    prisma.shift.findFirst
      .mockResolvedValueOnce(shiftRow())
      .mockResolvedValueOnce({ openingVersion: 2 });
    prisma.shift.updateMany.mockResolvedValue({ count: 0 });

    await expectAppError(
      service.close(actor, ESTABLISHMENT_ID, SHIFT_ID, {
        openingVersion: 1,
        cashSalesMinor: '0',
        withdrawalsTotalMinor: '0',
        countedCashMinor: 100,
      }),
      409,
      'SHIFT_OPENING_CHANGED',
    );
    expect(prisma.shift.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ openingVersion: 1 }) }),
    );
    expect(prisma.shiftClose.create).not.toHaveBeenCalled();
  });

  it('conserva la declaración y el conteo independiente aunque difieran', async () => {
    const { service, prisma } = buildService();
    const declaredAt = new Date();
    prisma.shift.findFirst.mockResolvedValueOnce({
      ...shiftRow(), establishment: { currency: 'COP' },
      cashCountId: CLOSE_ID, declaredCashMinor: 123n, declaredAt,
    }).mockResolvedValueOnce(closedShiftRow());
    prisma.shift.updateMany.mockResolvedValue({ count: 1 });
    prisma.shift.findUnique.mockResolvedValue({ responsibleUserId: RESPONSIBLE_ID });
    await service.close(actor, ESTABLISHMENT_ID, SHIFT_ID, {
      openingVersion: 1, cashCountId: CLOSE_ID, countedCashMinor: 120,
      withdrawalsTotalMinor: '0', cashSalesMinor: '0',
    });
    expect(prisma.shiftClose.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        cashCountId: CLOSE_ID, declaredCashMinor: 123n, declaredAt,
        countedCashMinor: 120n, closedByUserId: ACTOR_ID, responsibleUserId: RESPONSIBLE_ID,
      }),
    });
  });

  it('impide aprobar el conteo propio tras adquirir permisos', async () => {
    const { service, prisma } = buildService();
    prisma.shift.findFirst.mockResolvedValueOnce({
      ...shiftRow(), establishment: { currency: 'COP' },
      cashCountId: CLOSE_ID, declaredCashMinor: 0n, declaredAt: new Date(),
    });
    prisma.shift.updateMany.mockResolvedValue({ count: 1 });
    prisma.shift.findUnique.mockResolvedValue({ responsibleUserId: ACTOR_ID });
    await expectAppError(service.close(actor, ESTABLISHMENT_ID, SHIFT_ID, {
      openingVersion: 1, cashCountId: CLOSE_ID, countedCashMinor: 0,
      withdrawalsTotalMinor: '0', cashSalesMinor: '0',
    }), 403, 'SHIFT_SELF_REVIEW_FORBIDDEN');
    expect(prisma.shiftClose.create).not.toHaveBeenCalled();
  });

  it('conserva un recuento exacto y un ajuste negativo incluso con retiros al límite', async () => {
    const { service, prisma } = buildService();
    prisma.shift.findFirst
      .mockResolvedValueOnce({ ...shiftRow(), establishment: { currency: 'COP' } })
      .mockResolvedValueOnce(closedShiftRow());
    prisma.shift.updateMany.mockResolvedValue({ count: 1 });
    prisma.shift.findUnique.mockResolvedValue({ responsibleUserId: RESPONSIBLE_ID });
    prisma.shiftWithdrawal.findMany.mockResolvedValue([{ amountMinor: 9223372036854775807n }]);
    await service.close(actor, ESTABLISHMENT_ID, SHIFT_ID, {
      openingVersion: 1, cashSalesMinor: '0', withdrawalsTotalMinor: '9223372036854775807',
      countedCashMinor: '9007199254740993',
      adjustments: [{ paymentMethod: PaymentMethod.cash, amountMinor: -2, reason: 'Ajuste' }],
    });
    expect(prisma.shiftClose.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        countedCashMinor: 9007199254740993n,
        expectedCashMinor: null, cashDifferenceMinor: null,
        expectedCashWide: '-9223372036854775809',
        cashDifferenceWide: '9232379236109516802',
      }),
    });
  });

  it('congela la foto con ingresos por método, canceladas aparte y responsable', async () => {
    const { service, prisma, logger } = buildService();
    prisma.shift.findFirst
      .mockResolvedValueOnce({
        ...shiftRow(),
        establishment: { currency: 'COP' },
      })
      .mockResolvedValueOnce(closedShiftRow());
    prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        status: BookingStatus.confirmed,
        totalMinor: 50_000n,
        paymentMethod: PaymentMethod.cash,
      },
      {
        status: BookingStatus.no_show,
        totalMinor: 20_000n,
        paymentMethod: PaymentMethod.cash,
      },
      {
        status: BookingStatus.completed,
        totalMinor: 30_000n,
        paymentMethod: PaymentMethod.transfer,
      },
      {
        status: BookingStatus.cancelled,
        totalMinor: 90_000n,
        paymentMethod: PaymentMethod.card,
      },
    ]);
    prisma.shift.updateMany.mockResolvedValue({ count: 1 });
    prisma.shift.findUnique.mockResolvedValue({
      responsibleUserId: RESPONSIBLE_ID,
    });
    prisma.shiftClose.create.mockResolvedValue({ id: CLOSE_ID });

    const result = await service.close(actor, ESTABLISHMENT_ID, SHIFT_ID, {
      openingVersion: 1,
      cashSalesMinor: '70000',
      withdrawalsTotalMinor: '0',
      countedCashMinor: 68_000,
      adjustments: [
        {
          paymentMethod: PaymentMethod.cash,
          amountMinor: -2_000,
          reason: 'Faltante de caja',
        },
      ],
    });

    const [sql, site, start, end] = prisma.$queryRaw.mock.calls[1] as [TemplateStringsArray, string, Date, Date];
    expect(sql.join('')).toContain('ORDER BY id FOR SHARE');
    expect([site, start, end]).toEqual([
      ESTABLISHMENT_ID, new Date('2026-12-20T15:00:00.000Z'), new Date('2026-12-20T19:00:00.000Z'),
    ]);
    expect(prisma.shiftClose.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        shiftId: SHIFT_ID,
        establishmentId: ESTABLISHMENT_ID,
        closedByUserId: ACTOR_ID,
        responsibleUserId: RESPONSIBLE_ID,
        bookingsCount: 3,
        noShowCount: 1,
        cancelledCount: 1,
        totalMinor: 100_000n,
        adjustmentsTotalMinor: -2_000n,
        currency: 'COP',
        openingCashMinor: 0n,
        cashSalesMinor: 70_000n,
        withdrawalsTotalMinor: 0n,
        expectedCashMinor: 68_000n,
        countedCashMinor: 68_000n,
        cashDifferenceMinor: 0n,
        profitMinor: 100_000n,
        paymentTotals: {
          create: [
            {
              paymentMethod: PaymentMethod.cash,
              bookingsCount: 2,
              totalMinor: 70_000n,
            },
            {
              paymentMethod: PaymentMethod.transfer,
              bookingsCount: 1,
              totalMinor: 30_000n,
            },
          ],
        },
        adjustments: {
          create: [
            {
              paymentMethod: PaymentMethod.cash,
              amountMinor: -2_000n,
              reason: 'Faltante de caja',
            },
          ],
        },
      }),
    });
    expect(result).toMatchObject({
      status: ShiftStatus.closed,
      closes: [
        expect.objectContaining({
          bookingsCount: 3,
          cancelledCount: 1,
          totalMinor: '100000',
          adjustmentsTotalMinor: '-2000',
          responsibleUserId: RESPONSIBLE_ID,
          countedCashMinor: '68000',
          expectedCashMinor: '68000',
          cashDifferenceMinor: '0',
          profitMinor: '100000',
        }),
      ],
    } as Partial<ShiftResponse>);
    expect(logger.raw.info).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'shift.closed' }),
      'shift.closed',
    );
  });

  it('la foto toma el responsable vigente dentro de la transacción', async () => {
    const { service, prisma } = buildService();
    prisma.shift.findFirst
      .mockResolvedValueOnce({
        ...shiftRow(),
        establishment: { currency: 'COP' },
      })
      .mockResolvedValueOnce(closedShiftRow());
    prisma.booking.findMany.mockResolvedValue([]);
    prisma.shift.updateMany.mockResolvedValue({ count: 1 });
    // Se reasignó entre la lectura inicial y el cierre: la foto debe guardar
    // al responsable que sigue vigente al cerrar.
    prisma.shift.findUnique.mockResolvedValue({
      responsibleUserId: NEW_RESPONSIBLE_ID,
    });
    prisma.shiftClose.create.mockResolvedValue({ id: CLOSE_ID });

    await service.close(actor, ESTABLISHMENT_ID, SHIFT_ID, {
      openingVersion: 1,
      cashSalesMinor: '0',
      withdrawalsTotalMinor: '0',
      countedCashMinor: 0,
    });

    expect(prisma.shift.findUnique).toHaveBeenCalledWith({
      where: { id: SHIFT_ID },
      select: { responsibleUserId: true },
    });
    expect(prisma.shiftClose.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ responsibleUserId: NEW_RESPONSIBLE_ID }),
    });
  });

  it('rechaza cerrar un turno ya cerrado con 409', async () => {
    const { service, prisma } = buildService();
    prisma.shift.findFirst.mockResolvedValue(closedShiftRow());

    await expectAppError(
      service.close(actor, ESTABLISHMENT_ID, SHIFT_ID, { openingVersion: 1, cashSalesMinor: '0', withdrawalsTotalMinor: '0', countedCashMinor: 0, }),
      409,
      'SHIFT_ALREADY_CLOSED',
    );
    expect(prisma.shiftClose.create).not.toHaveBeenCalled();
  });

  it('no devuelve error de presentación después de confirmar el cierre', async () => {
    const { service, prisma, logger } = buildService();
    prisma.shift.findFirst
      .mockResolvedValueOnce({
        ...shiftRow(),
        establishment: { currency: 'COP' },
      })
      .mockResolvedValueOnce(closedShiftRow());
    prisma.booking.findMany
      .mockRejectedValueOnce(new Error('presentación caída'));
    prisma.shift.updateMany.mockResolvedValue({ count: 1 });
    prisma.shift.findUnique.mockResolvedValue({
      responsibleUserId: RESPONSIBLE_ID,
    });
    prisma.shiftClose.create.mockResolvedValue({ id: CLOSE_ID });

    await expect(
      service.close(actor, ESTABLISHMENT_ID, SHIFT_ID, {
        openingVersion: 1,
        cashSalesMinor: '0',
        withdrawalsTotalMinor: '0',
        countedCashMinor: 0,
      }),
    ).rejects.toThrow('presentación caída');
    expect(prisma.shiftClose.create).toHaveBeenCalledTimes(1);
    expect(logger.raw.info).not.toHaveBeenCalled();
  });
});

describe('ShiftsService.reopen', () => {
  it('no reabre el cierre sucesor ante un reintento tardío', async () => {
    const { service, prisma } = buildService();
    prisma.shift.findFirst.mockResolvedValue(closedShiftRow());
    prisma.shiftClose.findFirst.mockResolvedValue({ id: 'otro-cierre', countedCashMinor: 0n });
    await expectAppError(
      service.reopen(actor, ESTABLISHMENT_ID, SHIFT_ID, { closeId: CLOSE_ID }),
      409,
      'SHIFT_CLOSE_CHANGED',
    );
    expect(prisma.shift.updateMany).not.toHaveBeenCalled();
    expect(prisma.shiftClose.update).not.toHaveBeenCalled();
  });

  it('rechaza la reapertura de una foto histórica sin conteo', async () => {
    const { service, prisma } = buildService();
    prisma.shift.findFirst.mockResolvedValue(closedShiftRow());
    prisma.shift.updateMany.mockResolvedValue({ count: 1 });
    prisma.shiftClose.findFirst.mockResolvedValue({ id: CLOSE_ID, countedCashMinor: null });
    await expectAppError(
      service.reopen(actor, ESTABLISHMENT_ID, SHIFT_ID, { closeId: CLOSE_ID }), 409, 'SHIFT_HISTORICAL_CLOSE',
    );
    expect(prisma.shiftClose.update).not.toHaveBeenCalled();
  });

  it.each([0, 45000])('registra el fondo histórico verificado de %i al reabrir', async (amount) => {
    const { service, prisma } = buildService();
    prisma.shift.findFirst.mockResolvedValueOnce(closedShiftRow())
      .mockResolvedValueOnce(shiftRow({ openingCashMinor: BigInt(amount) }));
    prisma.shiftClose.findFirst.mockResolvedValue({ id: CLOSE_ID, countedCashMinor: null });
    prisma.shift.updateMany.mockResolvedValue({ count: 1 });
    await service.reopen(actor, ESTABLISHMENT_ID, SHIFT_ID, { closeId: CLOSE_ID, verifiedOpeningCashMinor: amount });
    expect(prisma.shift.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ openingCashMinor: BigInt(amount) }),
    }));
    expect(prisma.shiftClose.update).toHaveBeenCalledWith({
      where: { id: CLOSE_ID },
      data: expect.objectContaining({
        reopenedByUserId: ACTOR_ID, verifiedOpeningCashMinor: BigInt(amount),
      }),
    });
  });

  it('reabre el turno y marca la última foto, sin borrarla', async () => {
    const { service, prisma, logger } = buildService();
    prisma.shift.findFirst
      .mockResolvedValueOnce({
        id: SHIFT_ID,
        status: ShiftStatus.closed,
        date: new Date('2026-12-20T00:00:00.000Z'),
      })
      .mockResolvedValueOnce(shiftRow());
    prisma.shift.updateMany.mockResolvedValue({ count: 1 });
    prisma.shiftClose.findFirst.mockResolvedValue({ id: CLOSE_ID, countedCashMinor: 0n });

    const result = await service.reopen(actor, ESTABLISHMENT_ID, SHIFT_ID, { closeId: CLOSE_ID.toUpperCase() });

    expect(prisma.shiftClose.update).toHaveBeenCalledWith({
      where: { id: CLOSE_ID },
      data: expect.objectContaining({ reopenedByUserId: ACTOR_ID }),
    });
    expect(result.status).toBe(ShiftStatus.open);
    expect(logger.raw.info).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'shift.reopened' }),
      'shift.reopened',
    );
  });

  it('rechaza reabrir un turno abierto con 409', async () => {
    const { service, prisma } = buildService();
    prisma.shift.findFirst.mockResolvedValue({
      id: SHIFT_ID,
      status: ShiftStatus.open,
    });

    await expectAppError(
      service.reopen(actor, ESTABLISHMENT_ID, SHIFT_ID, { closeId: CLOSE_ID }),
      409,
      'SHIFT_ALREADY_OPEN',
    );
  });
});

describe('ShiftsService.reassign', () => {
  it('conserva la declaración al seleccionar al titular con otra capitalización', async () => {
    const { service, prisma } = buildService();
    const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    prisma.shift.findFirst.mockResolvedValue({ ...shiftRow(), responsibleUserId: userId });
    await expectAppError(service.reassign(actor, ESTABLISHMENT_ID, SHIFT_ID, {
      openingVersion: 1, responsibleUserId: userId.toUpperCase(),
    }), 409, 'SHIFT_RESPONSIBLE_UNCHANGED');
    expect(prisma.shift.updateMany).not.toHaveBeenCalled();
    expect(prisma.shiftResponsibleChange.create).not.toHaveBeenCalled();
  });

  it('rechaza una reasignación de la apertura anterior', async () => {
    const { service, prisma } = buildService();
    prisma.shift.findFirst.mockResolvedValue({ ...shiftRow(), openingVersion: 2 });
    await expectAppError(service.reassign(actor, ESTABLISHMENT_ID, SHIFT_ID, {
      openingVersion: 1, responsibleUserId: NEW_RESPONSIBLE_ID,
    }), 409, 'SHIFT_OPENING_CHANGED');
    expect(prisma.shift.updateMany).not.toHaveBeenCalled();
  });

  it('reasigna el responsable y deja el rastro de auditoría', async () => {
    const { service, prisma, logger } = buildService();
    prisma.shift.findFirst
      .mockResolvedValueOnce({
        id: SHIFT_ID,
        status: ShiftStatus.open,
        openingVersion: 1,
        responsibleUserId: RESPONSIBLE_ID,
      })
      .mockResolvedValueOnce(shiftRow({ responsibleUserId: NEW_RESPONSIBLE_ID }));
    prisma.membership.findUnique.mockResolvedValue({
      status: MembershipStatus.active,
    });
    prisma.shift.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.reassign(actor, ESTABLISHMENT_ID, SHIFT_ID, {
      openingVersion: 1,
      responsibleUserId: NEW_RESPONSIBLE_ID,
    });

    expect(prisma.shift.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ openingVersion: 1 }),
      data: expect.objectContaining({ cashCountId: null }),
    });
    expect(prisma.shiftResponsibleChange.create).toHaveBeenCalledWith({
      data: {
        shiftId: SHIFT_ID,
        establishmentId: ESTABLISHMENT_ID,
        previousUserId: RESPONSIBLE_ID,
        newUserId: NEW_RESPONSIBLE_ID,
        changedByUserId: ACTOR_ID,
      },
    });
    expect(result.responsibleUserId).toBe(NEW_RESPONSIBLE_ID);
    expect(logger.raw.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'shift.responsible_reassigned',
        previousUserId: RESPONSIBLE_ID,
        newUserId: NEW_RESPONSIBLE_ID,
      }),
      'shift.responsible_reassigned',
    );
  });

  it('rechaza reasignar un turno cerrado', async () => {
    const { service, prisma } = buildService();
    prisma.shift.findFirst.mockResolvedValue({
      id: SHIFT_ID,
      status: ShiftStatus.closed,
      responsibleUserId: RESPONSIBLE_ID,
    });

    await expectAppError(
      service.reassign(actor, ESTABLISHMENT_ID, SHIFT_ID, {
        openingVersion: 1,
        responsibleUserId: NEW_RESPONSIBLE_ID,
      }),
      409,
      'SHIFT_NOT_OPEN',
    );
  });
});

describe.each(['get', 'list'] as const)('lectura consistente de %s', (method) => {
  it('consulta el turno y las ventas en la misma transacción de lectura repetible', async () => {
    const { service, prisma } = buildService();
    const row = shiftRow();
    const tx = buildService().prisma;
    tx.shift.findFirst.mockResolvedValue(row);
    tx.shift.findMany.mockResolvedValue([row]);
    tx.booking.findMany.mockResolvedValue([{
      startsAt: row.startsAt, endsAt: row.endsAt, totalMinor: 25000n,
      status: BookingStatus.confirmed, paymentMethod: PaymentMethod.cash,
    }]);
    prisma.$transaction.mockImplementation((read: (client: PrismaMock) => unknown) => read(tx));

    const result = method === 'get'
      ? await service.get(ESTABLISHMENT_ID, SHIFT_ID)
      : (await service.list(ESTABLISHMENT_ID, { from: '2026-12-20', to: '2026-12-20' }))[0];

    expect(result.cashSalesMinor).toBe('25000');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'RepeatableRead' });
    expect(prisma.shift.findFirst).not.toHaveBeenCalled();
    expect(prisma.shift.findMany).not.toHaveBeenCalled();
    expect(prisma.booking.findMany).not.toHaveBeenCalled();
    expect(tx.booking.findMany).toHaveBeenCalledTimes(1);
  });
});

describe('ShiftsService.get', () => {
  it('distingue un cierre histórico de un conteo explícito en cero', async () => {
    const { service, prisma } = buildService();
    const row = closedShiftRow();
    const close = row.closes[0];
    prisma.shift.findFirst.mockResolvedValue(row);
    close.countedCashMinor = null;
    close.cashDifferenceMinor = null;
    const result = await service.get(ESTABLISHMENT_ID, SHIFT_ID);
    expect(result.expectedCashMinor).toBe('68000');
    expect(result.closes[0]).toMatchObject({
      countedCashMinor: null, cashDifferenceMinor: null, cashSalesMinor: '70000',
    });
    close.countedCashMinor = 0n;
    close.cashDifferenceMinor = -68000n;
    const counted = await service.get(ESTABLISHMENT_ID, SHIFT_ID);
    expect(counted.closes[0].countedCashMinor).toBe('0');
  });
});

describe('ShiftsService.createWithdrawal', () => {
  it('rechaza un retiro cuyo acumulado excede BIGINT', async () => {
    const { service, prisma } = buildService();
    prisma.$queryRaw.mockResolvedValue([{ status: ShiftStatus.open, openingVersion: 1 }]);
    prisma.shiftWithdrawal.aggregate.mockResolvedValue({
      _sum: { amountMinor: 9223372036854775807n },
    });
    await expectAppError(
      service.createWithdrawal(actor, ESTABLISHMENT_ID, SHIFT_ID, {
        openingVersion: 1, amountMinor: 1, withdrawnByName: 'Caja',
      }, 'limite'),
      409,
      'SHIFT_WITHDRAWAL_LIMIT',
    );
    expect(prisma.shiftWithdrawal.create).not.toHaveBeenCalled();
  });

  it.each(['canonical', 'legacy'])('recupera el retiro sin duplicarlo con hash %s', async (format) => {
    const { service, prisma } = buildService();
    const account = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const original = format === 'legacy' ? account.toUpperCase() : account;
    const requestHash = createHash('sha256')
      .update(JSON.stringify([1, 100, original, null])).digest('hex');
    prisma.$queryRaw.mockResolvedValue([{ status: ShiftStatus.closed }]);
    prisma.shiftWithdrawal.findUnique.mockResolvedValue({
      id: 'retiro', requestHash, openingVersion: 1, amountMinor: 100n, withdrawnAt: new Date(),
      recordedByUserId: ACTOR_ID, withdrawnByUserId: account, withdrawnByName: 'Ana',
    });
    const dto = { openingVersion: 1, amountMinor: 100, withdrawnByUserId: account.toUpperCase() };
    const result = await service.createWithdrawal(actor, ESTABLISHMENT_ID, SHIFT_ID, dto, 'retry');
    expect(result.id).toBe('retiro');
    await expectAppError(service.createWithdrawal(actor, ESTABLISHMENT_ID, SHIFT_ID,
      { ...dto, amountMinor: 101 }, 'retry'), 409, 'IDEMPOTENCY_KEY_REUSED');
    expect(prisma.shiftWithdrawal.create).not.toHaveBeenCalled();
  });

  it('registra el retiro con quién lo toma', async () => {
    const { service, prisma, logger } = buildService();
    prisma.$queryRaw.mockResolvedValue([{ status: ShiftStatus.open, openingVersion: 1 }]);
    prisma.membership.findUnique.mockResolvedValue({
      status: MembershipStatus.active,
      user: { profile: { displayName: 'Ana' } },
    });
    prisma.shiftWithdrawal.create.mockResolvedValue({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      amountMinor: 10_000n,
      withdrawnAt: new Date('2026-12-20T16:00:00.000Z'),
      recordedByUserId: ACTOR_ID,
      withdrawnByUserId: RESPONSIBLE_ID,
      withdrawnByName: 'Ana',
    });

    const result = await service.createWithdrawal(
      actor,
      ESTABLISHMENT_ID,
      SHIFT_ID,
      { openingVersion: 1, amountMinor: 10_000, withdrawnByUserId: RESPONSIBLE_ID },
      'retiro-1',
    );

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const query = prisma.$queryRaw.mock.calls[0][0] as TemplateStringsArray;
    expect(query.join('')).toContain('FOR UPDATE');
    expect(prisma.shiftWithdrawal.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ withdrawnByName: 'Ana' }),
    });
    expect(result).toMatchObject({
      amountMinor: '10000',
      withdrawnByUserId: RESPONSIBLE_ID,
    });
    expect(logger.raw.info).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'shift.withdrawal' }),
      'shift.withdrawal',
    );
  });

  it('rechaza un retiro en un turno cerrado', async () => {
    const { service, prisma } = buildService();
    prisma.$queryRaw.mockResolvedValue([{ status: ShiftStatus.closed }]);

    await expectAppError(
      service.createWithdrawal(actor, ESTABLISHMENT_ID, SHIFT_ID, {
        openingVersion: 1,
        amountMinor: 10_000,
        withdrawnByName: 'Caja',
      }, 'retiro-2'),
      409,
      'SHIFT_NOT_OPEN',
    );
    expect(prisma.shiftWithdrawal.create).not.toHaveBeenCalled();
  });
});

describe('ShiftsService.list', () => {
  it('rechaza rangos de más de 92 días', async () => {
    const { service } = buildService();

    await expectAppError(
      service.list(ESTABLISHMENT_ID, {
        from: '2026-01-01',
        to: '2026-06-01',
      }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('lista por fecha local de la sede en orden de inicio', async () => {
    const { service, prisma } = buildService();
    prisma.shift.findMany.mockResolvedValue([shiftRow()]);

    const rows = await service.list(ESTABLISHMENT_ID, {
      from: '2026-12-20',
      to: '2026-12-20',
    });

    expect(prisma.shift.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          establishmentId: ESTABLISHMENT_ID,
          date: {
            gte: new Date('2026-12-20T00:00:00.000Z'),
            lte: new Date('2026-12-20T00:00:00.000Z'),
          },
        },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      }),
    );
    expect(rows).toHaveLength(1);
  });
});
