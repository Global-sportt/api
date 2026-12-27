import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  DEFAULT_CURRENCY,
  findPlan,
  PERIODICITIES,
  PLAN_CATALOG,
  PLAN_IDS,
} from './plan-catalog';
import type {
  PlanCatalogView,
  PlanPriceView,
  PlanView,
  PublicPlanCatalogView,
} from './subscriptions.types';

const PLAN_DETAIL_SELECT = {
  id: true,
  name: true,
  benefits: {
    select: { capabilityCode: true, label: true },
    orderBy: { capabilityCode: 'asc' as const },
  },
};

type PlanDetailRow = {
  id: string;
  name: string;
  benefits: Array<{ capabilityCode: string; label: string }>;
};

/**
 * Catálogo comercial de planes: la oferta privada del portal y la pública del
 * sitio. No toca suscripciones ni la sede; solo proyecta `PLAN_CATALOG` y, en la
 * vista pública, las prestaciones registradas en `plan_benefits`.
 */
export class SubscriptionCatalogService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * `GET /subscriptions/plans`: catálogo comercial con precios, límites y
   * beneficios. Los precios y límites siguen saliendo de `PLAN_CATALOG`; los
   * beneficios, de `plan_benefits`.
   */
  async listPlans(): Promise<PlanCatalogView> {
    const byId = await this.planRowsById();

    return {
      currency: DEFAULT_CURRENCY,
      periodicities: PERIODICITIES,
      plans: PLAN_CATALOG.map((plan) => toPlanView(plan, byId.get(plan.id))),
    };
  }

  /**
   * `GET /subscriptions/plans/:planId`: detalle comercial de un plan.
   *
   * Incluye precio, límites y beneficios. Un identificador fuera del catálogo
   * comercial responde 404: el portal no inventa un plan.
   */
  async getPlan(planId: string): Promise<PlanView> {
    const definition = findPlan(planId);
    if (!definition) {
      throw new AppError(404, 'PLAN_NOT_FOUND', 'El plan no existe.');
    }

    const row = await this.prisma.plan.findUnique({
      where: { id: definition.id },
      select: PLAN_DETAIL_SELECT,
    });

    return toPlanView(definition, row ?? undefined);
  }

  private async planRowsById(): Promise<Map<string, PlanDetailRow>> {
    const rows = await this.prisma.plan.findMany({
      select: PLAN_DETAIL_SELECT,
    });
    return new Map(rows.map((plan) => [plan.id, plan]));
  }

  /**
   * `GET /public/plans`: catálogo comercial sin sesión para el sitio.
   *
   * Mismo sobre que `listPlans` (`currency`, `periodicities`, `plans`) y, por
   * plan, identificador, nombre visible y `prices`. Se omiten los datos
   * internos (`tier`, `limits`) y no se expone nada de la sede: ni
   * `establishments.plan_id`, ni suscripciones, ni cobros.
   *
   * Solo publica la oferta activa: los planes del catálogo comercial que este
   * CU sabe vender y que además existen en la base. Un plan creado a mano sin
   * precio no se publica en vez de inventarle uno.
   */
  async publicCatalog(): Promise<PublicPlanCatalogView> {
    const rows = await this.prisma.plan.findMany({
      select: {
        id: true,
        name: true,
        benefits: {
          select: { capabilityCode: true, label: true },
          orderBy: { capabilityCode: 'asc' },
        },
      },
    });

    const byId = new Map(rows.map((plan) => [plan.id, plan]));

    return {
      currency: DEFAULT_CURRENCY,
      periodicities: PERIODICITIES,
      plans: PLAN_IDS.flatMap((planId) => {
        const plan = byId.get(planId);
        const definition = findPlan(planId);
        if (!plan || !definition) return [];
        return [
          {
            id: plan.id,
            name: plan.name,
            prices: toPlanPrices(definition.prices),
            benefits: plan.benefits.map((benefit) => ({
              capability: benefit.capabilityCode,
              label: benefit.label,
            })),
          },
        ];
      }),
    };
  }
}

/**
 * Precios de una oferta como strings decimales (unidad mínima). `null` cuando
 * el plan no se cobra (Free). Reutiliza el mismo criterio que el catálogo
 * privado para que ambas vistas coincidan.
 */
function toPlanPrices(
  prices: { monthly: bigint; quarterly: bigint; yearly: bigint } | null,
): PlanPriceView | null {
  if (!prices) return null;
  return {
    monthly: prices.monthly.toString(),
    quarterly: prices.quarterly.toString(),
    yearly: prices.yearly.toString(),
  };
}

function toPlanView(
  plan: (typeof PLAN_CATALOG)[number],
  row?: PlanDetailRow,
): PlanView {
  return {
    id: plan.id,
    name: row?.name ?? plan.name,
    tier: plan.tier,
    prices: toPlanPrices(plan.prices),
    limits: plan.limits,
    benefits: (row?.benefits ?? []).map((benefit) => ({
      capability: benefit.capabilityCode,
      label: benefit.label,
    })),
  };
}
