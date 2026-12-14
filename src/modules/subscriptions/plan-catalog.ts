import { AppError } from '@/common/errors/app-error';

/**
 * Catálogo comercial de suscripciones.
 *
 * El *plan* (identidad y capacidades) es autoridad del CU de planes
 * (`establishments.plan_id` → `plans`). Este catálogo solo aporta lo que aquel
 * no define: el precio por periodicidad y los límites comerciales de cada
 * nivel. Los identificadores son los mismos (`free`, `basic`, `premium`) para
 * que ambos CU se enlacen sin traducir nada.
 *
 * Precios y límites son valores iniciales de producto, en la unidad mínima de
 * la moneda (pesos enteros para COP: `49_900` son 49.900 COP). Negocio los
 * ajusta en este único punto; no hay endpoint de administración en este CU.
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
export const DEFAULT_CURRENCY = 'COP';

/** Valor no consumido: se redondea a la baja para no cobrar de más. */
const BASIC_PRICES: Record<Periodicity, bigint> = {
  monthly: 49_900n,
  quarterly: 134_730n,
  yearly: 479_040n,
};

const PREMIUM_PRICES: Record<Periodicity, bigint> = {
  monthly: 99_900n,
  quarterly: 269_730n,
  yearly: 959_040n,
};

export const PLAN_CATALOG: readonly PlanDefinition[] = [
  {
    id: 'free',
    name: 'Gratuito',
    tier: 0,
    limits: { spaces: 1, monthlyBookings: 50 },
    prices: null,
  },
  {
    id: 'basic',
    name: 'Básico',
    tier: 1,
    limits: { spaces: 3, monthlyBookings: 500 },
    prices: BASIC_PRICES,
  },
  {
    id: 'premium',
    name: 'Premium',
    tier: 2,
    limits: { spaces: 10, monthlyBookings: 5_000 },
    prices: PREMIUM_PRICES,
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
