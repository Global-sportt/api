import { Prisma } from '@prisma/client';
import type { PermissionResolver } from '@/common/authz/authorization.types';
import type {
  CapabilityResolver,
} from '@/common/plans/capability-resolver.service';
import type { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import { PlansService, slugify } from '@/modules/plans/plans.service';
import { BASIC_PLAN_NAME, DUPLICATE_PLAN_NAME, EMPTY_PLAN_NAME, ESTABLISHMENT_ID, EVENTS_PLAN_NAME, LABEL, PADDED_LABEL, PADDED_PLAN_NAME, PLAN_NAME, PREMIUM_PLAN_NAME, SHORT_PLAN_NAME, WEIRD_PLAN_NAME } from './mocks/plan-fixtures';



const PLAN_ROW = {
  id: 'plan-competencias',
  name: PLAN_NAME,
  benefits: [
    { capabilityCode: 'eventos.gestionar', label: LABEL },
    { capabilityCode: 'noticias.crear', label: 'Noticias' },
  ],
};

type PrismaMock = {
  plan: {
    findMany: jest.Mock;
    findFirst: jest.Mock;
    findUnique: jest.Mock;
    create: jest.Mock;
  };
};

function buildPrisma(): PrismaMock {
  return {
    plan: {
      findMany: jest.fn().mockResolvedValue([PLAN_ROW]),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(PLAN_ROW),
      create: jest.fn().mockResolvedValue(PLAN_ROW),
    },
  };
}

function buildService(
  prisma: PrismaMock,
  capabilities = { resolve: jest.fn() },
  permissions = { resolve: jest.fn() },
) {
  return {
    service: new PlansService(
      prisma as unknown as PrismaService,
      capabilities as unknown as CapabilityResolver,
      permissions as unknown as PermissionResolver,
    ),
    capabilities,
    permissions,
  };
}

async function expectAppError(
  promise: Promise<unknown>,
  code: string,
  status: number,
  details?: unknown,
): Promise<void> {
  const error = await promise.catch((caught: unknown) => caught);

  expect(error).toMatchObject({ code, ...(details ? { details } : {}) });
  expect((error as AppError).getStatus()).toBe(status);
}

describe('PlansService.list', () => {
  it('mapea los beneficios al contrato de respuesta', async () => {
    const prisma = buildPrisma();
    const { service } = buildService(prisma);

    await expect(service.list()).resolves.toEqual([
      {
        id: 'plan-competencias',
        name: PLAN_NAME,
        benefits: [
          { capability: 'eventos.gestionar', label: LABEL },
          { capability: 'noticias.crear', label: 'Noticias' },
        ],
      },
    ]);
    expect(prisma.plan.findMany).toHaveBeenCalledWith({
      select: expect.objectContaining({ id: true, name: true }),
      orderBy: { id: 'asc' },
    });
  });
});

describe('PlansService.getById', () => {
  it('devuelve el plan con sus beneficios', async () => {
    const prisma = buildPrisma();
    const { service } = buildService(prisma);

    await expect(service.getById('plan-competencias')).resolves.toEqual({
      id: 'plan-competencias',
      name: PLAN_NAME,
      benefits: [
        { capability: 'eventos.gestionar', label: LABEL },
        { capability: 'noticias.crear', label: 'Noticias' },
      ],
    });
    expect(prisma.plan.findUnique).toHaveBeenCalledWith({
      where: { id: 'plan-competencias' },
      select: expect.objectContaining({ id: true, name: true }),
    });
  });

  it('responde 404 cuando el plan no existe', async () => {
    const prisma = buildPrisma();
    prisma.plan.findUnique.mockResolvedValue(null);
    const { service } = buildService(prisma);

    await expectAppError(service.getById('desconocido'), 'PLAN_NOT_FOUND', 404);
  });
});

describe('PlansService.listCapabilities', () => {
  it('publica el catálogo de capacidades con nombre y descripción', () => {
    const { service } = buildService(buildPrisma());

    expect(service.listCapabilities()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'eventos.gestionar',
          name: EVENTS_PLAN_NAME,
        }),
      ]),
    );
  });
});

describe('PlansService.create', () => {
  it('crea el plan con identificador derivado y beneficios normalizados', async () => {
    const prisma = buildPrisma();
    const { service } = buildService(prisma);

    const result = await service.create({
      name: PADDED_PLAN_NAME,
      benefits: [
        { capability: 'eventos.gestionar', label: PADDED_LABEL },
        { capability: 'noticias.crear', label: 'Noticias' },
      ],
    });

    expect(prisma.plan.findFirst).toHaveBeenCalledWith({
      where: { OR: [{ id: 'plan-competencias' }, { name: PLAN_NAME }] },
      select: { id: true },
    });
    expect(prisma.plan.create).toHaveBeenCalledWith({
      data: {
        id: 'plan-competencias',
        name: PLAN_NAME,
        benefits: {
          create: [
            { capabilityCode: 'eventos.gestionar', label: LABEL },
            { capabilityCode: 'noticias.crear', label: 'Noticias' },
          ],
        },
      },
      select: expect.objectContaining({ id: true, name: true }),
    });
    expect(result).toEqual({
      id: 'plan-competencias',
      name: PLAN_NAME,
      benefits: [
        { capability: 'eventos.gestionar', label: LABEL },
        { capability: 'noticias.crear', label: 'Noticias' },
      ],
    });
  });

  it('rechaza un plan sin beneficios y no escribe', async () => {
    const prisma = buildPrisma();
    const { service } = buildService(prisma);

    await expectAppError(
      service.create({ name: EMPTY_PLAN_NAME, benefits: [] }),
      'VALIDATION_ERROR',
      400,
      [{ field: 'benefits' }],
    );
    expect(prisma.plan.create).not.toHaveBeenCalled();
  });

  it('rechaza dos beneficios con la misma capacidad', async () => {
    const prisma = buildPrisma();
    const { service } = buildService(prisma);

    await expectAppError(
      service.create({
        name: DUPLICATE_PLAN_NAME,
        benefits: [
          { capability: 'eventos.gestionar', label: 'Uno' },
          { capability: 'eventos.gestionar', label: 'Dos' },
        ],
      }),
      'VALIDATION_ERROR',
      400,
    );
    expect(prisma.plan.create).not.toHaveBeenCalled();
  });

  it('rechaza una capacidad fuera del catálogo', async () => {
    const prisma = buildPrisma();
    const { service } = buildService(prisma);

    await expectAppError(
      service.create({
        name: WEIRD_PLAN_NAME,
        benefits: [{ capability: 'eventos.borrar', label: 'Borrar' }],
      }),
      'VALIDATION_ERROR',
      400,
      [{ field: 'benefits.0.capability' }],
    );
    expect(prisma.plan.create).not.toHaveBeenCalled();
  });

  it('rechaza un nombre demasiado corto', async () => {
    const prisma = buildPrisma();
    const { service } = buildService(prisma);

    await expectAppError(
      service.create({
        name: 'ab',
        benefits: [{ capability: 'eventos.gestionar', label: LABEL }],
      }),
      'VALIDATION_ERROR',
      400,
    );
  });

  it('rechaza un texto de beneficio demasiado corto', async () => {
    const prisma = buildPrisma();
    const { service } = buildService(prisma);

    await expectAppError(
      service.create({
        name: SHORT_PLAN_NAME,
        benefits: [{ capability: 'eventos.gestionar', label: 'ab' }],
      }),
      'VALIDATION_ERROR',
      400,
      [{ field: 'benefits.0.label' }],
    );
  });

  it('rechaza un nombre que no produce identificador', async () => {
    const prisma = buildPrisma();
    const { service } = buildService(prisma);

    await expectAppError(
      service.create({
        name: '¡¡¡¡',
        benefits: [{ capability: 'eventos.gestionar', label: LABEL }],
      }),
      'VALIDATION_ERROR',
      400,
    );
  });

  it('responde 409 cuando el plan ya existe', async () => {
    const prisma = buildPrisma();
    prisma.plan.findFirst.mockResolvedValue({ id: 'plan-competencias' });
    const { service } = buildService(prisma);

    await expectAppError(
      service.create({
        name: PLAN_NAME,
        benefits: [{ capability: 'eventos.gestionar', label: LABEL }],
      }),
      'PLAN_ALREADY_EXISTS',
      409,
    );
    expect(prisma.plan.create).not.toHaveBeenCalled();
  });

  it('traduce la violación de unicidad de la base a 409', async () => {
    const prisma = buildPrisma();
    prisma.plan.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '6.19.3',
      }),
    );
    const { service } = buildService(prisma);

    await expectAppError(
      service.create({
        name: PLAN_NAME,
        benefits: [{ capability: 'eventos.gestionar', label: LABEL }],
      }),
      'PLAN_ALREADY_EXISTS',
      409,
    );
  });
});

describe('PlansService.contextFor', () => {
  it('publica permisos y capacidades en listas distintas', async () => {
    const prisma = buildPrisma();
    const resolveCapabilities = jest.fn().mockResolvedValue({
      establishmentId: ESTABLISHMENT_ID,
      plan: { id: 'premium', name: PREMIUM_PLAN_NAME },
      capabilities: ['eventos.gestionar', 'noticias.crear'],
    });
    const resolvePermissions = jest.fn().mockResolvedValue({
      userId: 'user-1',
      permissions: {
        'establishment:read': 'establishment',
        'booking:create': 'own',
      },
      establishmentId: ESTABLISHMENT_ID,
      membershipStatus: 'active',
      isPlatformAdmin: false,
    });
    const { service } = buildService(
      prisma,
      { resolve: resolveCapabilities },
      { resolve: resolvePermissions },
    );

    const result = await service.contextFor(ESTABLISHMENT_ID, 'user-1');

    expect(result).toEqual({
      establishmentId: ESTABLISHMENT_ID,
      plan: { id: 'premium', name: PREMIUM_PLAN_NAME },
      permissions: {
        'establishment:read': 'establishment',
        'booking:create': 'own',
      },
      capabilities: ['eventos.gestionar', 'noticias.crear'],
    });
    // Las claves del grupo no se cuelan en la lista de capacidades.
    expect(result.capabilities).not.toContain('establishment:read');
    expect(Object.keys(result.permissions)).not.toContain('eventos.gestionar');
    expect(resolveCapabilities).toHaveBeenCalledWith(ESTABLISHMENT_ID);
    expect(resolvePermissions).toHaveBeenCalledWith('user-1', ESTABLISHMENT_ID);
  });
});

describe('slugify', () => {
  it('quita acentos y normaliza separadores', () => {
    expect(slugify(BASIC_PLAN_NAME)).toBe('basico');
    expect(slugify('  Plan   Premium 2026!! ')).toBe('plan-premium-2026');
  });

  it('devuelve cadena vacía cuando no queda nada utilizable', () => {
    expect(slugify('¡¡!!')).toBe('');
  });
});
