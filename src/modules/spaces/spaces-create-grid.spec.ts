import { SpaceStatus } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import { SlotsService } from './slots.service';
import { SpacesService } from './spaces.service';

const ESTABLISHMENT_ID = '11111111-1111-4111-8111-111111111111';
const SPACE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

interface TxMock {
  $queryRaw: jest.Mock;
  space: { findUnique: jest.Mock; create: jest.Mock; count: jest.Mock };
}

interface PrismaMock {
  $transaction: jest.Mock;
  $queryRaw: jest.Mock;
  space: { findUnique: jest.Mock; create: jest.Mock; count: jest.Mock };
}

function forbiddenRoot(name: string): jest.Mock {
  return jest.fn(() => {
    throw new Error(`createSpace no debe usar el cliente raíz (${name})`);
  });
}

function buildService(): {
  service: SpacesService;
  prisma: PrismaMock;
  tx: TxMock;
} {
  const tx: TxMock = {
    $queryRaw: jest
      .fn()
      .mockResolvedValue([{ id: ESTABLISHMENT_ID, plan_id: 'free' }]),
    space: {
      findUnique: jest.fn(),
      create: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
  };
  const prisma: PrismaMock = {
    $transaction: jest.fn((callback: (client: TxMock) => unknown) =>
      callback(tx),
    ),
    $queryRaw: forbiddenRoot('$queryRaw'),
    space: {
      findUnique: forbiddenRoot('space.findUnique'),
      create: forbiddenRoot('space.create'),
      count: forbiddenRoot('space.count'),
    },
  };
  return {
    service: new SpacesService(
      prisma as unknown as PrismaService,
      new SlotsService(),
    ),
    prisma,
    tx,
  };
}

function createdSpace(overrides: Record<string, unknown> = {}) {
  return {
    id: SPACE_ID,
    name: 'Cancha Norte',
    slug: 'cancha-norte',
    sport: 'futbol',
    presentationImageUrl: null,
    slotMinutes: 60,
    bufferMinutes: 0,
    basePriceMinor: 100_000n,
    status: SpaceStatus.active,
    createdAt: new Date('2026-12-13T12:00:00.000Z'),
    updatedAt: new Date('2026-12-13T12:00:00.000Z'),
    operatingHours: [],
    ...overrides,
  };
}

async function expectAppError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  try {
    await promise;
    throw new Error(`Se esperaba un AppError ${status} ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).getStatus()).toBe(status);
    expect((error as AppError).code).toBe(code);
  }
}

function expectRootUntouched(prisma: PrismaMock): void {
  expect(prisma.$queryRaw).not.toHaveBeenCalled();
  expect(prisma.space.findUnique).not.toHaveBeenCalled();
  expect(prisma.space.count).not.toHaveBeenCalled();
  expect(prisma.space.create).not.toHaveBeenCalled();
}

describe('CU-17tj301jmtn — grilla y días al crear la cancha', () => {
  it('crea la cancha con su grilla semanal en la misma escritura', async () => {
    const { service, prisma, tx } = buildService();
    tx.space.findUnique.mockResolvedValue(null);
    tx.space.create.mockResolvedValue(
      createdSpace({
        operatingHours: [
          { dayOfWeek: 1, opensAtMinutes: 540, closesAtMinutes: 720 },
          { dayOfWeek: 6, opensAtMinutes: 600, closesAtMinutes: 840 },
        ],
      }),
    );

    const response = await service.createSpace(ESTABLISHMENT_ID, {
      name: 'Cancha Norte',
      sport: 'futbol',
      basePriceMinor: 100000,
      operatingHours: [
        { dayOfWeek: 1, opensAtMinutes: 540, closesAtMinutes: 720 },
        { dayOfWeek: 6, opensAtMinutes: 600, closesAtMinutes: 840 },
      ],
    });

    expect(tx.space.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          operatingHours: {
            create: [
              { dayOfWeek: 1, opensAtMinutes: 540, closesAtMinutes: 720 },
              { dayOfWeek: 6, opensAtMinutes: 600, closesAtMinutes: 840 },
            ],
          },
        }),
      }),
    );
    expect(response.operatingHours).toEqual([
      { dayOfWeek: 1, opensAtMinutes: 540, closesAtMinutes: 720 },
      { dayOfWeek: 6, opensAtMinutes: 600, closesAtMinutes: 840 },
    ]);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expectRootUntouched(prisma);
  });

  it('rechaza dos franjas cruzadas del mismo día antes de escribir', async () => {
    const { service, prisma, tx } = buildService();
    tx.space.findUnique.mockResolvedValue(null);

    await expectAppError(
      service.createSpace(ESTABLISHMENT_ID, {
        name: 'Cancha Norte',
        sport: 'futbol',
        operatingHours: [
          { dayOfWeek: 1, opensAtMinutes: 540, closesAtMinutes: 780 },
          { dayOfWeek: 1, opensAtMinutes: 720, closesAtMinutes: 900 },
        ],
      }),
      400,
      'VALIDATION_ERROR',
    );

    expect(tx.space.create).not.toHaveBeenCalled();
    expectRootUntouched(prisma);
  });

  it('acepta franjas contiguas del mismo día (sin cruce)', async () => {
    const { service, prisma, tx } = buildService();
    tx.space.findUnique.mockResolvedValue(null);
    tx.space.create.mockResolvedValue(
      createdSpace({
        operatingHours: [
          { dayOfWeek: 1, opensAtMinutes: 540, closesAtMinutes: 720 },
          { dayOfWeek: 1, opensAtMinutes: 720, closesAtMinutes: 900 },
        ],
      }),
    );

    await expect(
      service.createSpace(ESTABLISHMENT_ID, {
        name: 'Cancha Norte',
        sport: 'futbol',
        operatingHours: [
          { dayOfWeek: 1, opensAtMinutes: 540, closesAtMinutes: 720 },
          { dayOfWeek: 1, opensAtMinutes: 720, closesAtMinutes: 900 },
        ],
      }),
    ).resolves.toBeDefined();
    expectRootUntouched(prisma);
  });

  it('rechaza una segunda cancha cuando el plan gratuito ya alcanzó su límite', async () => {
    const { service, prisma, tx } = buildService();
    tx.$queryRaw.mockResolvedValue([
      { id: ESTABLISHMENT_ID, plan_id: 'free' },
    ]);
    tx.space.findUnique.mockResolvedValue(null);
    tx.space.count.mockResolvedValue(1);

    await expectAppError(
      service.createSpace(ESTABLISHMENT_ID, {
        name: 'Cancha Dos',
        sport: 'futbol',
      }),
      409,
      'PLAN_LIMIT_REACHED',
    );

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.space.count).toHaveBeenCalledWith({
      where: { establishmentId: ESTABLISHMENT_ID },
    });
    expect(tx.space.create).not.toHaveBeenCalled();
    expectRootUntouched(prisma);
  });

  it('permite más canchas cuando el plan contratado incluye el cupo', async () => {
    const { service, prisma, tx } = buildService();
    tx.$queryRaw.mockResolvedValue([
      { id: ESTABLISHMENT_ID, plan_id: 'basic' },
    ]);
    tx.space.findUnique.mockResolvedValue(null);
    tx.space.count.mockResolvedValue(1);
    tx.space.create.mockResolvedValue(createdSpace());

    await expect(
      service.createSpace(ESTABLISHMENT_ID, {
        name: 'Cancha Dos',
        sport: 'futbol',
      }),
    ).resolves.toMatchObject({ id: SPACE_ID });
    expect(tx.space.create).toHaveBeenCalled();
    expectRootUntouched(prisma);
  });

  it('bloquea la fila de la sede dentro de la transacción antes de contar y crear', async () => {
    const { service, prisma, tx } = buildService();
    tx.$queryRaw.mockResolvedValue([
      { id: ESTABLISHMENT_ID, plan_id: 'premium' },
    ]);
    tx.space.findUnique.mockResolvedValue(null);
    tx.space.count.mockResolvedValue(0);
    tx.space.create.mockResolvedValue(createdSpace());

    await expect(
      service.createSpace(ESTABLISHMENT_ID, {
        name: 'Cancha Bloqueada',
        slug: 'cancha-bloqueada',
        sport: 'futbol',
      }),
    ).resolves.toMatchObject({ id: SPACE_ID });

    const [sqlParts, ...values] = tx.$queryRaw.mock.calls[0] as [
      string[],
      ...unknown[],
    ];
    expect(sqlParts.join('?')).toContain('FOR UPDATE');
    expect(values).toEqual([ESTABLISHMENT_ID]);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.space.count.mock.invocationCallOrder[0],
    );
    expect(tx.space.count.mock.invocationCallOrder[0]).toBeLessThan(
      tx.space.create.mock.invocationCallOrder[0],
    );
    expectRootUntouched(prisma);
  });

  it('responde 404 ESTABLISHMENT_NOT_FOUND si la fila bloqueada no existe', async () => {
    const { service, prisma, tx } = buildService();
    tx.$queryRaw.mockResolvedValue([]);

    await expectAppError(
      service.createSpace(ESTABLISHMENT_ID, {
        name: 'Cancha Sin Sede',
        sport: 'futbol',
      }),
      404,
      'ESTABLISHMENT_NOT_FOUND',
    );

    expect(tx.space.findUnique).not.toHaveBeenCalled();
    expect(tx.space.create).not.toHaveBeenCalled();
    expectRootUntouched(prisma);
  });

  it('rechaza una franja que termina antes de iniciar', async () => {
    const { service, prisma, tx } = buildService();
    tx.space.findUnique.mockResolvedValue(null);

    await expectAppError(
      service.createSpace(ESTABLISHMENT_ID, {
        name: 'Cancha Norte',
        sport: 'futbol',
        operatingHours: [
          { dayOfWeek: 1, opensAtMinutes: 900, closesAtMinutes: 600 },
        ],
      }),
      400,
      'VALIDATION_ERROR',
    );

    expect(tx.space.create).not.toHaveBeenCalled();
    expectRootUntouched(prisma);
  });
});
