import { SpaceStatus } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import { SlotsService } from './slots.service';
import { SpacesService } from './spaces.service';

const ESTABLISHMENT_ID = '11111111-1111-4111-8111-111111111111';
const SPACE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

interface PrismaMock {
  establishment: { findUnique: jest.Mock };
  space: { findUnique: jest.Mock; create: jest.Mock; count: jest.Mock };
}

function buildService(): { service: SpacesService; prisma: PrismaMock } {
  const prisma: PrismaMock = {
    establishment: { findUnique: jest.fn() },
    space: {
      findUnique: jest.fn(),
      create: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
  };
  return {
    service: new SpacesService(
      prisma as unknown as PrismaService,
      new SlotsService(),
    ),
    prisma,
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

describe('CU-17tj301jmtn — grilla y días al crear la cancha', () => {
  it('crea la cancha con su grilla semanal en la misma escritura', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.space.findUnique.mockResolvedValue(null);
    prisma.space.create.mockResolvedValue(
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

    expect(prisma.space.create).toHaveBeenCalledWith(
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
  });

  it('rechaza dos franjas cruzadas del mismo día antes de escribir', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.space.findUnique.mockResolvedValue(null);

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

    expect(prisma.space.create).not.toHaveBeenCalled();
  });

  it('acepta franjas contiguas del mismo día (sin cruce)', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.space.findUnique.mockResolvedValue(null);
    prisma.space.create.mockResolvedValue(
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
  });

  it('rechaza una segunda cancha cuando el plan gratuito ya alcanzó su límite', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({
      id: ESTABLISHMENT_ID,
      planId: 'free',
    });
    prisma.space.findUnique.mockResolvedValue(null);
    prisma.space.count.mockResolvedValue(1);

    await expectAppError(
      service.createSpace(ESTABLISHMENT_ID, {
        name: 'Cancha Dos',
        sport: 'futbol',
      }),
      409,
      'PLAN_LIMIT_REACHED',
    );

    expect(prisma.space.count).toHaveBeenCalledWith({
      where: { establishmentId: ESTABLISHMENT_ID },
    });
    expect(prisma.space.create).not.toHaveBeenCalled();
  });

  it('permite más canchas cuando el plan contratado incluye el cupo', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({
      id: ESTABLISHMENT_ID,
      planId: 'basic',
    });
    prisma.space.findUnique.mockResolvedValue(null);
    prisma.space.count.mockResolvedValue(1);
    prisma.space.create.mockResolvedValue(createdSpace());

    await expect(
      service.createSpace(ESTABLISHMENT_ID, {
        name: 'Cancha Dos',
        sport: 'futbol',
      }),
    ).resolves.toMatchObject({ id: SPACE_ID });
    expect(prisma.space.create).toHaveBeenCalled();
  });

  it('rechaza una franja que termina antes de iniciar', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.space.findUnique.mockResolvedValue(null);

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

    expect(prisma.space.create).not.toHaveBeenCalled();
  });
});
