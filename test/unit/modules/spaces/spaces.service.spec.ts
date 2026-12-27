import { EstablishmentStatus, SpaceStatus } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import { SlotsService } from '@/modules/spaces/slots.service';
import { SpacesService } from '@/modules/spaces/spaces.service';

const ESTABLISHMENT_ID = '11111111-1111-4111-8111-111111111111';
const SPACE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MONDAY = '2026-06-15';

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
    const appError = error as AppError;
    expect(appError.getStatus()).toBe(status);
    expect(appError.code).toBe(code);
  }
}

function activeSpace() {
  return {
    id: SPACE_ID,
    name: 'Cancha 1',
    slug: 'cancha-1',
    sport: 'futbol',
    slotMinutes: 60,
    bufferMinutes: 0,
    basePriceMinor: 300000n,
    status: SpaceStatus.active,
    operatingHours: [
      { dayOfWeek: 1, opensAtMinutes: 9 * 60, closesAtMinutes: 12 * 60 },
    ],
    priceRules: [],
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

describe('SpacesService', () => {
  let prisma: {
    establishment: { findUnique: jest.Mock };
    space: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
      findUnique: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
    };
    scheduleException: { findMany: jest.Mock };
  };
  let service: SpacesService;

  beforeEach(() => {
    prisma = {
      establishment: { findUnique: jest.fn() },
      space: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      scheduleException: { findMany: jest.fn() },
    };
    service = new SpacesService(
      prisma as unknown as PrismaService,
      new SlotsService(),
    );
  });

  it('lista las canchas del establecimiento con sus horarios', async () => {
    prisma.establishment.findUnique.mockResolvedValue({
      id: ESTABLISHMENT_ID,
      timezone: 'America/Bogota',
      currency: 'COP',
    });
    prisma.space.findMany.mockResolvedValue([
      {
        ...activeSpace(),
        createdAt: new Date('2026-06-01T12:00:00.000Z'),
        updatedAt: new Date('2026-06-02T12:00:00.000Z'),
      },
    ]);

    const spaces = await service.listSpaces(ESTABLISHMENT_ID);

    expect(prisma.space.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { establishmentId: ESTABLISHMENT_ID } }),
    );
    expect(spaces).toEqual([
      expect.objectContaining({
        id: SPACE_ID,
        name: 'Cancha 1',
        basePriceMinor: '300000',
        operatingHours: [
          { dayOfWeek: 1, opensAtMinutes: 540, closesAtMinutes: 720 },
        ],
      }),
    ]);
  });

  it('devuelve 404 ESTABLISHMENT_NOT_FOUND si el tenant no existe', async () => {
    prisma.establishment.findUnique.mockResolvedValue(null);

    await expectAppError(
      service.listSpaces(ESTABLISHMENT_ID),
      404,
      'ESTABLISHMENT_NOT_FOUND',
    );
  });

  it('devuelve 404 SPACE_NOT_FOUND para una cancha de otro tenant', async () => {
    prisma.establishment.findUnique.mockResolvedValue({
      id: ESTABLISHMENT_ID,
      timezone: 'America/Bogota',
      currency: 'COP',
    });
    prisma.space.findFirst.mockResolvedValue(null);

    await expectAppError(
      service.getAvailability(ESTABLISHMENT_ID, SPACE_ID, MONDAY),
      404,
      'SPACE_NOT_FOUND',
    );
  });

  it('no expone establecimientos inactivos en la ruta pública', async () => {
    prisma.establishment.findUnique.mockResolvedValue({
      id: ESTABLISHMENT_ID,
      timezone: 'America/Bogota',
      currency: 'COP',
      status: EstablishmentStatus.suspended,
      spaces: [activeSpace()],
    });

    await expectAppError(
      service.getPublicAvailability('slug', MONDAY),
      404,
      'ESTABLISHMENT_NOT_FOUND',
    );
  });

  it('respeta una excepción cerrada en la disponibilidad pública', async () => {
    prisma.establishment.findUnique.mockResolvedValue({
      id: ESTABLISHMENT_ID,
      timezone: 'America/Bogota',
      currency: 'COP',
      status: EstablishmentStatus.active,
      spaces: [activeSpace()],
    });
    prisma.scheduleException.findMany.mockResolvedValue([
      {
        spaceId: SPACE_ID,
        date: new Date(`${MONDAY}T00:00:00.000Z`),
        isClosed: true,
        opensAtMinutes: null,
        closesAtMinutes: null,
        reason: 'Mantenimiento',
      },
    ]);

    const result = await service.getPublicAvailability('slug', MONDAY);

    expect(result.spaces).toHaveLength(1);
    expect(result.spaces[0].slots).toEqual([]);
  });

  it('actualiza presentationImageUrl, null y blanco en updateSpace', async () => {
    prisma.establishment.findUnique.mockResolvedValue({
      id: ESTABLISHMENT_ID,
      timezone: 'America/Bogota',
      currency: 'COP',
    });
    prisma.space.findFirst.mockResolvedValue({ id: SPACE_ID });
    prisma.space.update.mockResolvedValue({
      ...activeSpace(),
      presentationImageUrl: '/static/space-covers/padel.jpg',
      createdAt: new Date('2026-06-01T12:00:00.000Z'),
      updatedAt: new Date('2026-06-02T12:00:00.000Z'),
    });

    const updated = await service.updateSpace(ESTABLISHMENT_ID, SPACE_ID, {
      presentationImageUrl: '  /static/space-covers/padel.jpg  ',
    });

    expect(prisma.space.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { presentationImageUrl: '/static/space-covers/padel.jpg' },
      }),
    );
    expect(updated.presentationImageUrl).toBe('/static/space-covers/padel.jpg');

    prisma.space.update.mockResolvedValue({
      ...activeSpace(),
      presentationImageUrl: null,
      createdAt: new Date('2026-06-01T12:00:00.000Z'),
      updatedAt: new Date('2026-06-02T12:00:00.000Z'),
    });

    await service.updateSpace(ESTABLISHMENT_ID, SPACE_ID, {
      presentationImageUrl: '   ',
    });
    expect(prisma.space.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: { presentationImageUrl: null },
      }),
    );
  });

  it('rechaza presentationImageUrl demasiado larga', async () => {
    prisma.establishment.findUnique.mockResolvedValue({
      id: ESTABLISHMENT_ID,
      timezone: 'America/Bogota',
      currency: 'COP',
    });
    prisma.space.findFirst.mockResolvedValue({ id: SPACE_ID });

    await expectAppError(
      service.updateSpace(ESTABLISHMENT_ID, SPACE_ID, {
        presentationImageUrl: `https://cdn.example.com/${'x'.repeat(501)}`,
      }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('rechaza una foto de cancha de un dominio ajeno cuando hay almacenamiento', async () => {
    const scoped = new SpacesService(
      prisma as unknown as PrismaService,
      new SlotsService(),
      { r2Config: { publicBaseUrl: 'https://cdn.example.com/media' } } as never,
    );
    prisma.establishment.findUnique.mockResolvedValue({
      id: ESTABLISHMENT_ID,
      timezone: 'America/Bogota',
      currency: 'COP',
    });
    prisma.space.findFirst.mockResolvedValue({ id: SPACE_ID });

    await expectAppError(
      scoped.updateSpace(ESTABLISHMENT_ID, SPACE_ID, {
        presentationImageUrl: 'https://cdn.example.com.evil.test/a.jpg',
      }),
      400,
      'VALIDATION_ERROR',
    );
    await expectAppError(
      scoped.updateSpace(ESTABLISHMENT_ID, SPACE_ID, {
        presentationImageUrl: 'https://cdn.example.com/otra-cosa/a.jpg',
      }),
      400,
      'VALIDATION_ERROR',
    );
    expect(prisma.space.update).not.toHaveBeenCalled();
  });

  it('rechaza una foto de cancha con forma inválida (protocol-relative o http)', async () => {
    prisma.establishment.findUnique.mockResolvedValue({
      id: ESTABLISHMENT_ID,
      timezone: 'America/Bogota',
      currency: 'COP',
    });
    prisma.space.findFirst.mockResolvedValue({ id: SPACE_ID });

    for (const presentationImageUrl of [
      '//cdn.example.com/a.jpg',
      'http://cdn.example.com/a.jpg',
    ]) {
      await expectAppError(
        service.updateSpace(ESTABLISHMENT_ID, SPACE_ID, {
          presentationImageUrl,
        }),
        400,
        'VALIDATION_ERROR',
      );
    }

    expect(prisma.space.update).not.toHaveBeenCalled();
  });

  it('devuelve 400 VALIDATION_ERROR con una fecha imposible', async () => {
    await expectAppError(
      service.getPublicAvailability('slug', '2026-02-30'),
      400,
      'VALIDATION_ERROR',
    );
    expect(prisma.establishment.findUnique).not.toHaveBeenCalled();
  });

  describe('grilla semanal al crear la cancha', () => {
    it('crea la cancha con su grilla semanal en la misma escritura', async () => {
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

    // Las reglas de la grilla (cruce, franja invertida, tope de franjas) se
    // cubren en `schedule.service.spec.ts`; aquí se comprueba que la grilla
    // inválida no llega a escribir la cancha.
    it('rechaza dos franjas cruzadas del mismo día antes de escribir', async () => {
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
  });
});
