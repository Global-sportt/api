import { AppError } from '@/common/errors/app-error';
import {
  FREE_PLAN_ID,
  findPlan,
  type PlanId,
  type PlanLimits,
} from '@/modules/subscriptions/plan-catalog';

/**
 * Límites comerciales aplicados en la API.
 *
 * `PlanLimits` (catálogo de suscripciones) define cuántas canchas y reservas
 * incluye cada plan. Este módulo es el único lugar que convierte esos números
 * en una denegación `409 PLAN_LIMIT_REACHED` para que los servicios no
 * dupliquen el cálculo ni el código de error.
 */

/** Una cuenta puede tener como máximo un establecimiento en el plan gratuito. */
export const FREE_ACCOUNT_ESTABLISHMENT_LIMIT = 1;

export type PlanLimitResource = 'spaces' | 'establishments';

function planForLimits(planId: string): {
  id: PlanId;
  name: string;
  limits: PlanLimits;
} {
  const plan = findPlan(planId) ?? findPlan(FREE_PLAN_ID);
  if (!plan) {
    // El catálogo siempre declara Free; si faltara es un error de despliegue.
    throw new AppError(
      500,
      'INTERNAL_ERROR',
      'No pudimos resolver los límites del plan.',
    );
  }
  return plan;
}

function limitReached(
  limit: PlanLimitResource,
  planId: string,
  max: number,
  current: number,
  message: string,
): AppError {
  return new AppError(409, 'PLAN_LIMIT_REACHED', message, {
    limit,
    planId,
    max,
    current,
  });
}

/** Deniega crear una cancha más cuando la sede ya agotó su plan. */
export function assertSpaceLimit(planId: string, currentSpaces: number): void {
  const plan = planForLimits(planId);
  if (currentSpaces >= plan.limits.spaces) {
    throw limitReached(
      'spaces',
      plan.id,
      plan.limits.spaces,
      currentSpaces,
      `Tu plan ${plan.name} permite como máximo ${plan.limits.spaces} ${
        plan.limits.spaces === 1 ? 'cancha' : 'canchas'
      }. Mejora tu plan para agregar más.`,
    );
  }
}

/** Deniega crear otra sede gratuita cuando la cuenta ya tiene una. */
export function assertFreeEstablishmentLimit(freeOwned: number): void {
  if (freeOwned >= FREE_ACCOUNT_ESTABLISHMENT_LIMIT) {
    throw limitReached(
      'establishments',
      FREE_PLAN_ID,
      FREE_ACCOUNT_ESTABLISHMENT_LIMIT,
      freeOwned,
      'Tu cuenta ya tiene un establecimiento en el plan gratuito. Mejora tu plan para crear más sedes.',
    );
  }
}
