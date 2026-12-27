import type { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import { CapabilityResolver } from '@/common/plans/capability-resolver.service';
import { BASIC_PLAN_NAME, PLANS_ESTABLISHMENT_ID } from '../mocks/common-fixtures';


const ESTABLISHMENT_ID = PLANS_ESTABLISHMENT_ID;

type PrismaMock = {
  authorizationVersion: { findUnique: jest.Mock };
  establishment: { findUnique: jest.Mock };
};

function buildPrisma(): PrismaMock {
  return {
    authorizationVersion: {
      findUnique: jest.fn().mockResolvedValue({ version: 1n }),
    },
    establishment: {
      findUnique: jest.fn().mockResolvedValue({
        id: ESTABLISHMENT_ID,
        plan: {
          id: 'basic',
          name: BASIC_PLAN_NAME,
          benefits: [
            { capabilityCode: 'eventos.gestionar' },
            { capabilityCode: 'noticias.crear' },
          ],
        },
      }),
    },
  };
}

function buildResolver(prisma: PrismaMock): CapabilityResolver {
  return new CapabilityResolver(prisma as unknown as PrismaService);
}

describe('CapabilityResolver', () => {
  it('resuelve el plan y sus capacidades ordenadas', async () => {
    const prisma = buildPrisma();
    const resolver = buildResolver(prisma);

    const resolved = await resolver.resolve(ESTABLISHMENT_ID);

    expect(resolved).toEqual({
      establishmentId: ESTABLISHMENT_ID,
      plan: { id: 'basic', name: BASIC_PLAN_NAME },
      capabilities: ['eventos.gestionar', 'noticias.crear'],
    });
    expect(prisma.establishment.findUnique).toHaveBeenCalledWith({
      where: { id: ESTABLISHMENT_ID },
      select: {
        id: true,
        plan: {
          select: {
            id: true,
            name: true,
            benefits: {
              select: { capabilityCode: true },
              orderBy: { capabilityCode: 'asc' },
            },
          },
        },
      },
    });
  });

  it('usa la caché en la segunda lectura de la misma versión', async () => {
    const prisma = buildPrisma();
    const resolver = buildResolver(prisma);

    await resolver.resolve(ESTABLISHMENT_ID);
    await resolver.resolve(ESTABLISHMENT_ID);

    expect(prisma.establishment.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.authorizationVersion.findUnique).toHaveBeenCalledTimes(2);
  });

  it('no comparte el arreglo cacheado con el llamador', async () => {
    const prisma = buildPrisma();
    const resolver = buildResolver(prisma);

    const first = await resolver.resolve(ESTABLISHMENT_ID);
    first.capabilities.push('noticias.crear');
    first.plan.name = 'mutado';

    const second = await resolver.resolve(ESTABLISHMENT_ID);

    expect(second.capabilities).toEqual([
      'eventos.gestionar',
      'noticias.crear',
    ]);
    expect(second.plan.name).toBe(BASIC_PLAN_NAME);
  });

  it('recarga cuando cambia la versión global de autorización', async () => {
    const prisma = buildPrisma();
    prisma.authorizationVersion.findUnique
      .mockResolvedValueOnce({ version: 1n })
      .mockResolvedValueOnce({ version: 2n });
    const resolver = buildResolver(prisma);

    await resolver.resolve(ESTABLISHMENT_ID);
    await resolver.resolve(ESTABLISHMENT_ID);

    expect(prisma.establishment.findUnique).toHaveBeenCalledTimes(2);
  });

  it('invalidate() fuerza la siguiente lectura contra la base', async () => {
    const prisma = buildPrisma();
    const resolver = buildResolver(prisma);

    await resolver.resolve(ESTABLISHMENT_ID);
    resolver.invalidate();
    await resolver.resolve(ESTABLISHMENT_ID);

    expect(prisma.establishment.findUnique).toHaveBeenCalledTimes(2);
  });

  it('responde 404 cuando el establecimiento no existe', async () => {
    const prisma = buildPrisma();
    prisma.establishment.findUnique.mockResolvedValue(null);
    const resolver = buildResolver(prisma);

    const error = await resolver
      .resolve(ESTABLISHMENT_ID)
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code: 'ESTABLISHMENT_NOT_FOUND' });
    expect((error as AppError).getStatus()).toBe(404);
  });

  it('has() responde si el plan incluye la capacidad', async () => {
    const prisma = buildPrisma();
    const resolver = buildResolver(prisma);

    await expect(
      resolver.has(ESTABLISHMENT_ID, 'eventos.gestionar'),
    ).resolves.toBe(true);
    await expect(
      resolver.has(ESTABLISHMENT_ID, 'convocatorias.lanzar'),
    ).resolves.toBe(false);
  });
});
