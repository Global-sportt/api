import { BookingStatus, CallStatus, Prisma } from '@prisma/client';
import type { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import { CallsService } from './calls.service';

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
  callParticipant: { findUnique: jest.Mock; count: jest.Mock; create: jest.Mock };
};

type PrismaMock = {
  booking: { findFirst: jest.Mock };
  call: { findUnique: jest.Mock; create: jest.Mock };
  callParticipant: { findUnique: jest.Mock; count: jest.Mock; create: jest.Mock };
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
      },
    ]),
    callParticipant: {
      findUnique: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue({ callId: CALL_ID, userId: OTHER_ID }),
      ...overrides.callParticipant,
    },
    ...overrides,
  };
}

function buildPrisma(tx: TxMock = buildTx()): PrismaMock {
  return {
    booking: {
      findFirst: jest.fn().mockResolvedValue({
        id: BOOKING_ID,
        establishmentId: ESTABLISHMENT_ID,
        status: BookingStatus.confirmed,
      }),
    },
    call: {
      findUnique: jest.fn().mockResolvedValue(callRow()),
      create: jest.fn().mockResolvedValue({ id: CALL_ID }),
    },
    callParticipant: tx.callParticipant,
    $transaction: jest.fn(async (callback: (tx: TxMock) => unknown) =>
      callback(tx),
    ),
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
  it('exige una reserva propia y responde 404 si no lo es', async () => {
    const prisma = buildPrisma();
    prisma.booking.findFirst.mockResolvedValue(null);
    const { service } = buildService(prisma);

    await expectAppError(
      service.createForBooking(USER_ID, BOOKING_ID, VALID_DTO),
      'BOOKING_NOT_FOUND',
      404,
    );
    expect(prisma.call.create).not.toHaveBeenCalled();
  });

  it('solo admite reservas confirmadas', async () => {
    const prisma = buildPrisma();
    prisma.booking.findFirst.mockResolvedValue({
      id: BOOKING_ID,
      establishmentId: ESTABLISHMENT_ID,
      status: BookingStatus.pending_payment,
    });
    const { service } = buildService(prisma);

    await expectAppError(
      service.createForBooking(USER_ID, BOOKING_ID, VALID_DTO),
      'CALL_BOOKING_NOT_CONFIRMED',
      409,
    );
    expect(prisma.call.create).not.toHaveBeenCalled();
  });

  it('traduce la reserva con convocatoria previa a 409', async () => {
    const prisma = buildPrisma();
    prisma.call.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('unique', {
        code: 'P2002',
        clientVersion: 'test',
        meta: { target: ['booking_id'] },
      }),
    );
    const { service } = buildService(prisma);

    await expectAppError(
      service.createForBooking(USER_ID, BOOKING_ID, VALID_DTO),
      'CALL_ALREADY_EXISTS',
      409,
    );
  });

  it('crea con la descripción recortada y devuelve el detalle', async () => {
    const { service, prisma } = buildService();

    const created = await service.createForBooking(USER_ID, BOOKING_ID, VALID_DTO);

    expect(prisma.call.create).toHaveBeenCalledWith({
      data: {
        establishmentId: ESTABLISHMENT_ID,
        bookingId: BOOKING_ID,
        createdByUserId: USER_ID,
        description: 'Faltan dos para el partido del sábado.',
        slots: 2,
      },
      select: { id: true },
    });
    expect(created.id).toBe(CALL_ID);
    expect(created.joinedCount).toBe(0);
    expect(created.remainingSlots).toBe(2);
  });

  it('rechaza cupos fuera de rango sin escribir', async () => {
    const { service, prisma } = buildService();

    await expectAppError(
      service.createForBooking(USER_ID, BOOKING_ID, {
        ...VALID_DTO,
        slots: 0,
      }),
      'VALIDATION_ERROR',
      400,
    );
    expect(prisma.call.create).not.toHaveBeenCalled();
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
      },
    ]);
    const { service } = buildService(buildPrisma(tx));

    await expectAppError(service.join(CALL_ID, OTHER_ID), 'CALL_NOT_OPEN', 409);
  });

  it('responde 404 si la convocatoria no existe', async () => {
    const tx = buildTx();
    tx.$queryRaw.mockResolvedValue([]);
    const { service } = buildService(buildPrisma(tx));

    await expectAppError(service.join(CALL_ID, OTHER_ID), 'CALL_NOT_FOUND', 404);
  });
});
