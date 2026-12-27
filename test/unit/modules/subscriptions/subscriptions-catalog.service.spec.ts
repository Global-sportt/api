import type { PrismaService } from '@/prisma/prisma.service';
import { PLAN_CATALOG, PLAN_IDS } from '@/modules/subscriptions/plan-catalog';
import {
  SubscriptionCatalogService,
} from '@/modules/subscriptions/subscriptions-catalog.service';
import { BASIC_PLAN_NAME, PREMIUM_PLAN_NAME } from './mocks/subscription-fixtures';


function buildService(
  rows: unknown[] = [],
  unique: unknown = null,
) {
  const prisma = {
    plan: {
      findMany: jest.fn().mockResolvedValue(rows),
      findUnique: jest.fn().mockResolvedValue(unique),
    },
  } as unknown as PrismaService;

  return new SubscriptionCatalogService(prisma);
}

describe('SubscriptionCatalogService', () => {
  it('proyecta los precios del catálogo como strings y deja Free en null', async () => {
    const service = buildService();

    const { plans } = await service.listPlans();

    expect(plans.map((plan) => plan.id)).toEqual(PLAN_CATALOG.map((plan) => plan.id));
    for (const definition of PLAN_CATALOG) {
      const view = plans.find((plan) => plan.id === definition.id)!;
      expect(view.prices).toEqual(
        definition.prices
          ? {
              monthly: definition.prices.monthly.toString(),
              quarterly: definition.prices.quarterly.toString(),
              yearly: definition.prices.yearly.toString(),
            }
          : null,
      );
      expect(view.tier).toBe(definition.tier);
      expect(view.limits).toBe(definition.limits);
      expect(view.benefits).toEqual([]);
    }
  });

  it('incluye los beneficios registrados en la base', async () => {
    const service = buildService([
      {
        id: 'basic',
        name: BASIC_PLAN_NAME,
        benefits: [
          { capabilityCode: 'eventos.gestionar', label: 'Competencias' },
        ],
      },
    ]);

    const { plans } = await service.listPlans();
    const basic = plans.find((plan) => plan.id === 'basic');

    expect(basic?.benefits).toEqual([
      { capability: 'eventos.gestionar', label: 'Competencias' },
    ]);
  });

  it('devuelve el detalle comercial de un plan con sus beneficios', async () => {
    const service = buildService([], {
      id: 'premium',
      name: PREMIUM_PLAN_NAME,
      benefits: [
        { capabilityCode: 'convocatorias.lanzar', label: 'Convocatorias' },
      ],
    });

    await expect(service.getPlan('premium')).resolves.toMatchObject({
      id: 'premium',
      name: PREMIUM_PLAN_NAME,
      benefits: [{ capability: 'convocatorias.lanzar', label: 'Convocatorias' }],
    });
  });

  it('responde 404 cuando el plan no está en el catálogo comercial', async () => {
    const service = buildService();

    await expect(service.getPlan('enterprise')).rejects.toMatchObject({
      code: 'PLAN_NOT_FOUND',
    });
  });

  it('publica en el sitio los mismos precios que la vista privada', async () => {
    const service = buildService(
      PLAN_IDS.map((planId) => ({ id: planId, name: planId, benefits: [] })),
    );

    const privateCatalog = await service.listPlans();
    const privatePrices = new Map(
      privateCatalog.plans.map((plan) => [plan.id, plan.prices]),
    );
    const publicCatalog = await service.publicCatalog();

    expect(publicCatalog.plans.map((plan) => [plan.id, plan.prices])).toEqual(
      PLAN_IDS.map((planId) => [planId, privatePrices.get(planId)]),
    );
  });
});
