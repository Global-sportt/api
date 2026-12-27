import { SubscriptionPeriodStatus, SubscriptionStatus } from '@prisma/client';
import { CHARGE_ROW_ID, REPORT_ID, SUBSCRIPTION_ID } from './subscription-fixtures';

/**
 * Respuestas de los bloqueos compartidos de `payment-reservation.ts`.
 *
 * Cada `FOR UPDATE` del módulo se reconoce por el alias que devuelve —el del
 * contrato, el del período o la tabla del cargo— y el doble contesta la fila de
 * esa tabla, como haría Postgres. Los valores por omisión describen el caso que
 * casi todas las suites esperan: contrato activo con renovación, consentimiento
 * y sin baja programada; período abierto y cargo presente.
 *
 * Los bloqueos que solo piden el `id` de la suscripción y filtran por estado
 * —el de `ensurePeriod` al abrir el período, el del canje de un cupón— también
 * existen mientras el contrato bloqueado exista: si la suite dice que la
 * suscripción ya no está, tampoco lo están.
 *
 * Una suite que no mira filas concretas usa `lockQuery()` tal cual. La que
 * necesita modelar un cambio entre dos lecturas —una baja pedida mientras el
 * checkout está en vuelo, por ejemplo— arma su propio `$queryRaw` con
 * `lockedSubscriptionRow` y `periodLockRow`.
 */

export const LOCK_CONSENT_AT = new Date('2026-12-01T00:00:00.000Z');

/** Fila de `lockSubscription`. */
export interface LockedSubscriptionRow {
  subscription_status: SubscriptionStatus;
  current_period_start: Date | null;
  current_period_end: Date | null;
  pending_plan_id: string | null;
  pending_plan_effective_at: Date | null;
  recontract_claimed_at: Date | null;
  auto_renew: boolean;
  cancel_at_period_end: boolean;
  auto_charge_consent_at: Date | null;
  auto_charge_revoked_at: Date | null;
}

export function lockedSubscriptionRow(
  overrides: Partial<LockedSubscriptionRow> = {},
): LockedSubscriptionRow {
  return {
    subscription_status: SubscriptionStatus.active,
    current_period_start: null,
    current_period_end: null,
    pending_plan_id: null,
    pending_plan_effective_at: null,
    recontract_claimed_at: null,
    auto_renew: true,
    cancel_at_period_end: false,
    auto_charge_consent_at: LOCK_CONSENT_AT,
    auto_charge_revoked_at: null,
    ...overrides,
  };
}

/** Fila de la segunda consulta de `lockPeriod`. */
export interface PeriodLockRow {
  period_status: SubscriptionPeriodStatus;
  period_paid_at: Date | null;
}

export function periodLockRow(overrides: Partial<PeriodLockRow> = {}): PeriodLockRow {
  return {
    period_status: SubscriptionPeriodStatus.pending,
    period_paid_at: null,
    ...overrides,
  };
}

export interface LockAnswers {
  /** Consultas que la suite no distingue (por ejemplo la del webhook, que ya
   *  llega con la fila armada por el propio doble). */
  fallback?: unknown[];
  charge?: unknown[];
  subscription?: unknown[];
  period?: unknown[];
  /** Hay una transferencia pendiente de revisión sobre el período. */
  pendingTransfer?: boolean;
}

/**
 * Doble de `tx.$queryRaw`: despacha cada bloqueo a la respuesta de su tabla.
 */
export function lockQuery(
  answers: LockAnswers = {},
): (sql: TemplateStringsArray) => unknown[] {
  const {
    fallback = [],
    charge = [{ id: CHARGE_ROW_ID }],
    subscription = [lockedSubscriptionRow()],
    period = [periodLockRow()],
    pendingTransfer = false,
  } = answers;

  return (sql) => {
    const text = sql[0];
    if (text.includes('FROM "subscription_charges"')) return fallback;
    if (text.includes('FROM subscription_charges')) return charge;
    if (text.includes('AS subscription_status')) return subscription;
    // Bloqueo condicional de la fila del contrato que solo pide su `id`.
    if (text.includes('FROM subscriptions')) {
      return subscription.length === 0 ? [] : [{ id: SUBSCRIPTION_ID }];
    }
    if (text.includes('AS period_status')) return period;
    if (text.includes('subscription_transfer_reports')) {
      return pendingTransfer ? [{ id: REPORT_ID }] : [];
    }
    return fallback;
  };
}
