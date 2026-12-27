import { BadRequestException } from '@nestjs/common';
import { BookingStatus, CallStatus, Prisma } from '@prisma/client';
import type { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import { CallsService } from '@/modules/calls/calls.service';

const USER_ID = '1f2e3d4c-5b6a-4978-8f1e-2d3c4b5a6978';
const OTHER_ID = '2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d';
const BOOKING_ID = '3b4c5d6e-7f8a-4b9c-8d1e-2f3a4b5c6d7e';
const CALL_ID = '4c5d6e7f-8a9b-4cad-9e2f-3a4b5c6d7e8f';
const ESTABLISHMENT_ID = '0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b';

function callRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CALL_ID,
    establishmentId: ESTABLISHMENT_ID,
    bookingId: BOOKING_ID,
    createdByUserId: USER_ID,
    description: 'Faltan dos para el partido del sábado.',
    slots: 2,
    status: CallStatus.open,
    createdAt: new Date('2026-12-13T10:00:00.000Z'),
    participants: [],
    ...overrides,
  };
}

type TxMock = {
  $queryRaw: jest.Mock;
  call: { create: jest.Mock };
  callParticipant: {
    findUnique: jest.Mock;
    findMany: jest.Mock;
    count: jest.Mock;
    create: jest.Mock;
  };
};

type PrismaMock = {
  call: { findUnique: jest.Mock; findMany: jest.Mock; create: jest.Mock };
  callParticipant: {
    findUnique: jest.Mock;
    findMany: jest.Mock;
    count: jest.Mock;
    create: jest.Mock;
  };
  $transaction: jest.Mock;
};

function buildTx(overrides: Partial<TxMock> = {}): TxMock {
  return {
    $queryRaw: jest.fn().mockResolvedValue([
      {
        id: CALL_ID,
        created_by_user_id: USER_ID,
        slots: 2,
        status: CallStatus.open,
        booking_status: BookingStatus.confirmed,
      },
    ]),
    call: {
      create: jest.fn().mockResolvedValue({ id: CALL_ID }),
      ...overrides.call,
    },
    callParticipant: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue({ callId: CALL_ID, userId: OTHER_ID }),
      ...overrides.callParticipant,
    },
    ...overrides,
  };
}

function buildPrisma(tx: TxMock = buildTx()): PrismaMock {
  return {
    call: {
      findUnique: jest.fn().mockResolvedValue(callRow()),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({ id: CALL_ID }),
    },
    callParticipant: tx.callParticipant,
    $transaction: jest.fn(async (callback: (tx: TxMock) => unknown) =>
      callback(tx),
    ),
  };
}

/** Fila de reserva que devuelve el bloqueo `FOR SHARE` al crear. */
function lockedBooking(overrides: Record<string, unknown> = {}) {
  return {
    id: BOOKING_ID,
    establishment_id: ESTABLISHMENT_ID,
    status: BookingStatus.confirmed,
    ...overrides,
  };
}

function buildService(prisma: PrismaMock = buildPrisma()) {
  return {
    service: new CallsService(prisma as unknown as PrismaService),
    prisma,
  };
}

async function expectAppError(
  promise: Promise<unknown>,
  code: string,
  status: number,
): Promise<void> {
  const error = await promise.catch((caught: unknown) => caught);

  expect(error).toMatchObject({ code });
  expect((error as AppError).getStatus()).toBe(status);
}

const VALID_DTO = {
  description: '  Faltan dos para el partido del sábado.  ',
  slots: 2,
};

describe('CallsService.createForBooking', () => {
  function buildCreateTx(rows: unknown[]) {
    const tx = buildTx();
    tx.$queryRaw.mockResolvedValue(rows);
    return tx;
  }

  it('exige una reserva propia y responde 404 si no lo es', async () => {
    const tx = buildCreateTx([]);
    const prisma = buildPrisma(tx);
    const { service } = buildService(prisma);

    await expectAppError(
      service.createForBooking(USER_ID, BOOKING_ID, VALID_DTO),
      'BOOKING_NOT_FOUND',
      404,
    );
    expect(tx.call.create).not.toHaveBeenCalled();
  });

  it('filtra por el jugador de la reserva, no por quién la creó', async () => {
    const tx = buildCreateTx([lockedBooking()]);
    const { service } = buildService(buildPrisma(tx));

    await service.createForBooking(USER_ID, BOOKING_ID, VALID_DTO);

    const [strings, ...values] = tx.$queryRaw.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    expect(strings.join(' ')).toContain('player_id');
    expect(strings.join(' ')).not.toContain('created_by_user_id');
    expect(values).toEqual([BOOKING_ID, USER_ID]);
  });

  it('solo admite reservas confirmadas', async () => {
    const tx = buildCreateTx([
      lockedBooking({ status: BookingStatus.pending_payment }),
    ]);
    const { service } = buildService(buildPrisma(tx));

    await expectAppError(
      service.createForBooking(USER_ID, BOOKING_ID, VALID_DTO),
      'CALL_BOOKING_NOT_CONFIRMED',
      409,
    );
    expect(tx.call.create).not.toHaveBeenCalled();
  });

  it('traduce la reserva con convocatoria previa a 409', async () => {
    const tx = buildCreateTx([lockedBooking()]);
    tx.call.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('unique', {
        code: 'P2002',
        clientVersion: 'test',
        meta: { target: ['booking_id'] },
      }),
    );
    const { service } = buildService(buildPrisma(tx));

    await expectAppError(
      service.createForBooking(USER_ID, BOOKING_ID, VALID_DTO),
      'CALL_ALREADY_EXISTS',
      409,
    );
  });

  it('crea con la descripción recortada y devuelve el detalle', async () => {
    const tx = buildCreateTx([lockedBooking()]);
    const { service, prisma } = buildService(buildPrisma(tx));

    const created = await service.createForBooking(USER_ID, BOOKING_ID, VALID_DTO);

    expect(tx.call.create).toHaveBeenCalledWith({
      data: {
        establishmentId: ESTABLISHMENT_ID,
        bookingId: BOOKING_ID,
        createdByUserId: USER_ID,
        description: 'Faltan dos para el partido del sábado.',
        slots: 2,
      },
      select: { id: true },
    });
    expect(prisma.call.findUnique).toHaveBeenCalledWith({
      where: { id: CALL_ID },
      select: expect.objectContaining({ id: true }),
    });
    expect(created.id).toBe(CALL_ID);
    expect(created.joinedCount).toBe(0);
    expect(created.remainingSlots).toBe(2);
  });

  it('rechaza cupos fuera de rango sin abrir transacción', async () => {
    const { service, prisma } = buildService();

    await expectAppError(
      service.createForBooking(USER_ID, BOOKING_ID, {
        ...VALID_DTO,
        slots: 0,
      }),
      'VALIDATION_ERROR',
      400,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('CallsService.join', () => {
  it('bloquea la fila de la convocatoria antes de contar', async () => {
    const tx = buildTx();
    const prisma = buildPrisma(tx);
    prisma.call.findUnique.mockResolvedValue(
      callRow({ participants: [{ userId: OTHER_ID, joinedAt: new Date() }] }),
    );
    const { service } = buildService(prisma);

    await service.join(CALL_ID, OTHER_ID);

    expect(prisma.$transaction).toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.callParticipant.create).toHaveBeenCalledWith({
      data: { callId: CALL_ID, userId: OTHER_ID },
    });
  });

  it('el organizador no ocupa cupo', async () => {
    const { service } = buildService();

    await expectAppError(
      service.join(CALL_ID, USER_ID),
      'CALL_ORGANIZER_CANNOT_JOIN',
      409,
    );
  });

  it('rechaza la adhesión duplicada', async () => {
    const tx = buildTx();
    tx.callParticipant.findUnique.mockResolvedValue({ userId: OTHER_ID });
    const { service } = buildService(buildPrisma(tx));

    await expectAppError(
      service.join(CALL_ID, OTHER_ID),
      'CALL_ALREADY_JOINED',
      409,
    );
    expect(tx.callParticipant.create).not.toHaveBeenCalled();
  });

  it('rechaza el sobrecupo', async () => {
    const tx = buildTx();
    tx.callParticipant.count.mockResolvedValue(2);
    const { service } = buildService(buildPrisma(tx));

    await expectAppError(service.join(CALL_ID, OTHER_ID), 'CALL_FULL', 409);
    expect(tx.callParticipant.create).not.toHaveBeenCalled();
  });

  it('rechaza una convocatoria cerrada', async () => {
    const tx = buildTx();
    tx.$queryRaw.mockResolvedValue([
      {
        id: CALL_ID,
        created_by_user_id: USER_ID,
        slots: 2,
        status: CallStatus.closed,
        booking_status: BookingStatus.confirmed,
      },
    ]);
    const { service } = buildService(buildPrisma(tx));

    await expectAppError(service.join(CALL_ID, OTHER_ID), 'CALL_NOT_OPEN', 409);
  });

  it('no admite adhesiones si la reserva está cancelada', async () => {
    const tx = buildTx();
    tx.$queryRaw.mockResolvedValue([
      {
        id: CALL_ID,
        created_by_user_id: USER_ID,
        slots: 2,
        status: CallStatus.open,
        booking_status: BookingStatus.cancelled,
      },
    ]);
    const { service } = buildService(buildPrisma(tx));

    await expectAppError(
      service.join(CALL_ID, OTHER_ID),
      'CALL_BOOKING_CANCELLED',
      409,
    );
    expect(tx.callParticipant.create).not.toHaveBeenCalled();
  });

  it('tampoco admite una reserva que dejó de estar confirmada', async () => {
    const tx = buildTx();
    tx.$queryRaw.mockResolvedValue([
      {
        id: CALL_ID,
        created_by_user_id: USER_ID,
        slots: 2,
        status: CallStatus.open,
        booking_status: BookingStatus.pending_payment,
      },
    ]);
    const { service } = buildService(buildPrisma(tx));

    await expectAppError(
      service.join(CALL_ID, OTHER_ID),
      'CALL_BOOKING_NOT_CONFIRMED',
      409,
    );
    expect(tx.callParticipant.create).not.toHaveBeenCalled();
  });

  it('responde 404 si la convocatoria no existe', async () => {
    const tx = buildTx();
    tx.$queryRaw.mockResolvedValue([]);
    const { service } = buildService(buildPrisma(tx));

    await expectAppError(service.join(CALL_ID, OTHER_ID), 'CALL_NOT_FOUND', 404);
  });
});

function callSummaryRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CALL_ID,
    establishmentId: ESTABLISHMENT_ID,
    createdByUserId: USER_ID,
    description: 'Faltan dos para el partido del sábado.',
    slots: 2,
    status: CallStatus.open,
    createdAt: new Date('2026-12-13T10:00:00.000Z'),
    _count: { participants: 0 },
    ...overrides,
  };
}

describe('CallsService.listOpen', () => {
  it('lista solo abiertas y no devuelve datos personales', async () => {
    const prisma = buildPrisma();
    prisma.call.findMany.mockResolvedValue([
      callSummaryRow({ _count: { participants: 1 } }),
    ]);
    const { service } = buildService(prisma);

    const page = await service.listOpen(OTHER_ID, { limit: 10 });

    expect(prisma.call.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { status: CallStatus.open },
            { booking: { is: { status: BookingStatus.confirmed } } },
          ],
        },
        take: 11,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    );

    expect(page.items).toEqual([
      {
        id: CALL_ID,
        establishmentId: ESTABLISHMENT_ID,
        description: 'Faltan dos para el partido del sábado.',
        slots: 2,
        status: CallStatus.open,
        joinedCount: 1,
        remainingSlots: 1,
        createdAt: '2026-12-13T10:00:00.000Z',
        joinedByMe: false,
        organizedByMe: false,
      },
    ]);
    // Sin identidades: ni organizador, ni reserva, ni participantes.
    expect(page.items[0]).not.toHaveProperty('createdByUserId');
    expect(page.items[0]).not.toHaveProperty('bookingId');
    expect(page.items[0]).not.toHaveProperty('participants');
  });

  it('acota por sede cuando se pide', async () => {
    const prisma = buildPrisma();
    const { service } = buildService(prisma);

    await service.listOpen(USER_ID, { limit: 5, establishmentId: ESTABLISHMENT_ID });

    expect(prisma.call.findMany.mock.calls[0][0].where).toEqual({
      AND: [
        { status: CallStatus.open },
        { booking: { is: { status: BookingStatus.confirmed } } },
        { establishmentId: ESTABLISHMENT_ID },
      ],
    });
  });

  it('marca lo propio y lo ya adherido sin consultar si la página está vacía', async () => {
    const prisma = buildPrisma();
    const { service } = buildService(prisma);

    const page = await service.listOpen(USER_ID, {});

    expect(page.items).toEqual([]);
    expect(page.nextCursor).toBeNull();
    expect(page.hasMore).toBe(false);
    expect(prisma.callParticipant.findMany).not.toHaveBeenCalled();
  });

  it('calcula joinedByMe y organizedByMe para el solicitante', async () => {
    const prisma = buildPrisma();
    prisma.call.findMany.mockResolvedValue([
      callSummaryRow({ id: CALL_ID }),
      callSummaryRow({ id: OTHER_ID, createdByUserId: OTHER_ID }),
    ]);
    prisma.callParticipant.findMany.mockResolvedValue([{ callId: OTHER_ID }]);
    const { service } = buildService(prisma);

    const page = await service.listOpen(USER_ID, { limit: 10 });

    expect(prisma.callParticipant.findMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, callId: { in: [CALL_ID, OTHER_ID] } },
      select: { callId: true },
    });
    expect(page.items.map((item) => item.organizedByMe)).toEqual([true, false]);
    expect(page.items.map((item) => item.joinedByMe)).toEqual([false, true]);
  });

  it('pagina con cursor descendente sobre (createdAt, id)', async () => {
    const prisma = buildPrisma();
    prisma.call.findMany.mockResolvedValue([
      callSummaryRow({ id: CALL_ID }),
      callSummaryRow({
        id: OTHER_ID,
        createdAt: new Date('2026-12-13T09:00:00.000Z'),
      }),
    ]);
    const { service } = buildService(prisma);

    const first = await service.listOpen(USER_ID, { limit: 1 });

    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toEqual(expect.any(String));

    prisma.call.findMany.mockResolvedValue([]);
    await service.listOpen(USER_ID, {
      limit: 1,
      cursor: first.nextCursor as string,
    });

    expect(prisma.call.findMany.mock.calls[1][0].where.AND).toEqual(
      expect.arrayContaining([
        {
          OR: [
            { createdAt: { lt: new Date('2026-12-13T10:00:00.000Z') } },
            {
              createdAt: new Date('2026-12-13T10:00:00.000Z'),
              id: { lt: CALL_ID },
            },
          ],
        },
      ]),
    );
  });

  it('rechaza un cursor que no es opaco', async () => {
    const { service } = buildService();

    await expect(
      service.listOpen(USER_ID, { cursor: 'no-es-un-cursor' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
