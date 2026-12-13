import type { PrismaService } from '@/prisma/prisma.service';
import { PLAN_CATALOG, PLAN_IDS } from './plan-catalog';
import { SubscriptionCatalogService } from './subscriptions-catalog.service';

function buildService(rows: unknown[] = []) {
  const prisma = {
    plan: { findMany: jest.fn().mockResolvedValue(rows) },
  } as unknown as PrismaService;

  return new SubscriptionCatalogService(prisma);
}

describe('SubscriptionCatalogService', () => {
  it('proyecta los precios del catálogo como strings y deja Free en null', () => {
    const service = buildService();

    const { plans } = service.listPlans();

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
    }
  });

  it('publica en el sitio los mismos precios que la vista privada', async () => {
    const service = buildService(
      PLAN_IDS.map((planId) => ({ id: planId, name: planId, benefits: [] })),
    );

    const privatePrices = new Map(
      service.listPlans().plans.map((plan) => [plan.id, plan.prices]),
    );
    const publicCatalog = await service.publicCatalog();

    expect(publicCatalog.plans.map((plan) => [plan.id, plan.prices])).toEqual(
      PLAN_IDS.map((planId) => [planId, privatePrices.get(planId)]),
    );
  });
});
