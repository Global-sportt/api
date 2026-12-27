import { AppError } from '@/common/errors/app-error';
import { subscriptionSettings } from './subscription-settings';

/**
 * Catálogo comercial de suscripciones.
 *
 * Identidad, nombre y nivel de cada plan viven aquí; precios, límites y moneda
 * salen de `.env` (`subscription-settings`) para que negocio los cambie sin
 * tocar código. Los identificadores (`free`, `basic`, `premium`) son los mismos
 * que usa el CU de planes (`establishments.plan_id` → `plans`).
 */

export const PLAN_IDS = ['free', 'basic', 'premium'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const PAID_PLAN_IDS = ['basic', 'premium'] as const;
export type PaidPlanId = (typeof PAID_PLAN_IDS)[number];

export const PERIODICITIES = ['monthly', 'quarterly', 'yearly'] as const;
export type Periodicity = (typeof PERIODICITIES)[number];

export interface PlanLimits {
  spaces: number;
  monthlyBookings: number;
}

export interface PlanDefinition {
  id: PlanId;
  name: string;
  /** Orden comercial: un ascenso sube de nivel y un descenso lo baja. */
  tier: number;
  limits: PlanLimits;
  /** `null` en Free: no se contrata ni se cobra. */
  prices: Record<Periodicity, bigint> | null;
}

export const FREE_PLAN_ID: PlanId = 'free';

const settings = subscriptionSettings();

export const DEFAULT_CURRENCY = settings.currency;

export const PLAN_CATALOG: readonly PlanDefinition[] = [
  {
    id: 'free',
    name: 'Gratuito',
    tier: 0,
    limits: {
      spaces: settings.plans.free.maxSpaces,
      monthlyBookings: settings.plans.free.monthlyBookings,
    },
    prices: null,
  },
  {
    id: 'basic',
    name: 'Básico',
    tier: 1,
    limits: {
      spaces: settings.plans.basic.maxSpaces,
      monthlyBookings: settings.plans.basic.monthlyBookings,
    },
    prices: settings.plans.basic.prices,
  },
  {
    id: 'premium',
    name: 'Premium',
    tier: 2,
    limits: {
      spaces: settings.plans.premium.maxSpaces,
      monthlyBookings: settings.plans.premium.monthlyBookings,
    },
    prices: settings.plans.premium.prices,
  },
];

const BY_ID = new Map<string, PlanDefinition>(
  PLAN_CATALOG.map((plan) => [plan.id, plan]),
);

export function findPlan(planId: string): PlanDefinition | undefined {
  return BY_ID.get(planId);
}

/** Plan del catálogo o 400: un identificador desconocido nunca se persiste. */
export function requirePlan(planId: string): PlanDefinition {
  const plan = findPlan(planId);
  if (!plan) {
    throw new AppError(
      400,
      'UNKNOWN_PLAN',
      `El plan "${planId}" no existe en el catálogo.`,
    );
  }
  return plan;
}

export function requirePaidPlan(planId: string): PlanDefinition & {
  prices: Record<Periodicity, bigint>;
} {
  const plan = requirePlan(planId);
  if (plan.prices === null) {
    throw new AppError(
      409,
      'FREE_PLAN_NOT_BILLABLE',
      'El plan Gratuito no se contrata ni se cobra.',
    );
  }
  return plan as PlanDefinition & {
    prices: Record<Periodicity, bigint>;
  };
}

export function priceFor(planId: string, periodicity: Periodicity): bigint {
  const plan = requirePaidPlan(planId);
  return plan.prices[periodicity];
}

export function limitsFor(planId: string): PlanLimits {
  return requirePlan(planId).limits;
}

/**
 * Plan que corresponde al importe persistido de un período, o `null` cuando el
 * importe no identifica a ninguno.
 *
 * Es la evidencia que queda de un período creado antes de que existiera
 * `subscription_periods.plan_id`: el importe se calculó con el precio del plan
 * comprado al abrir el período. Devolver `null` —en vez del plan vigente— es
 * deliberado: adivinar ascendería a una sede que pagó un plan inferior.
 */
export function planForPersistedPrice(
  amountMinor: bigint,
  periodicity: Periodicity,
): PlanId | null {
  if (amountMinor === 0n) return FREE_PLAN_ID;
  const match = PLAN_CATALOG.find(
    (plan) => plan.prices !== null && plan.prices[periodicity] === amountMinor,
  );
  return match ? match.id : null;
}

export function isUpgrade(fromPlanId: string, toPlanId: string): boolean {
  return requirePlan(toPlanId).tier > requirePlan(fromPlanId).tier;
}

/**
 * Plan que la sede puede usar *hoy*. Una suscripción sin primer pago, pausada
 * por rechazo definitivo o expirada vuelve a los límites Free; solo `active`
 * disfruta del plan contratado.
 */
export function effectivePlanId(
  status: 'pending_payment' | 'active' | 'paused' | 'expired',
  planId: string,
): PlanId {
  if (status !== 'active') return FREE_PLAN_ID;
  return requirePlan(planId).id;
}
