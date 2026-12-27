import {
  SubscriptionPeriodStatus,
  SubscriptionStatus,
  type Prisma,
} from '@prisma/client';

/**
 * Orden único de bloqueos del módulo: **cargo → suscripción → período**.
 *
 * Todas las rutas que escriben sobre un contrato bloquean en ese orden:
 *
 * - La confirmación del webhook toma el cargo por referencia (`lockCharge`),
 *   después la suscripción y por último el período (`approvePaidPeriod`).
 * - El cobro diario bloquea el cargo reservado, relee la suscripción —baja
 *   programada, renovación y consentimiento— y solo entonces el período.
 * - El pago manual y la recuperación de un intento abandonado bloquean el
 *   cargo que retoman antes de la suscripción y del período.
 * - La aprobación de transferencias bloquea suscripción y período; el cargo
 *   del ingreso lo crea ella misma, así que nadie más puede tenerlo tomado.
 *
 * Un solo orden convierte las carreras en esperas: `recordSession` (diario) y
 * la aprobación de una transferencia sobre el mismo período ya no forman el
 * ciclo suscripción→período contra período→suscripción, ni el diario contra
 * una confirmación que bloqueó su cargo primero.
 *
 * Dos bloques se toman fuera de ese orden y no participan del ciclo:
 * `billing_campaigns` (canje de cupón, siempre antes de la suscripción) y las
 * filas que nacen dentro de la propia transacción, que se bloquean —si hace
 * falta— después de crearlas porque todavía nadie más puede verlas.
 */

/** Estado del contrato releído con su fila bloqueada. */
export interface LockedSubscription {
  subscription_status: SubscriptionStatus;
  current_period_start: Date | null;
  current_period_end: Date | null;
  pending_plan_id: string | null;
  pending_plan_effective_at: Date | null;
  /** Sello de la recontratación en vuelo (`subscriptions.recontract_claimed_at`). */
  recontract_claimed_at: Date | null;
  auto_renew: boolean;
  cancel_at_period_end: boolean;
  auto_charge_consent_at: Date | null;
  auto_charge_revoked_at: Date | null;
}

/** Estado del período releído con su fila bloqueada. */
export interface PeriodLockState {
  period_status: SubscriptionPeriodStatus;
  period_paid_at: Date | null;
}

/** Período y contrato releídos con las dos filas bloqueadas. */
export interface LockedPeriod extends LockedSubscription, PeriodLockState {}

/**
 * Bloquea el cargo antes que cualquier otra fila del contrato. Devuelve `false`
 * cuando la fila ya no existe: la transacción no debe escribir nada más.
 */
export async function lockChargeRow(
  tx: Prisma.TransactionClient,
  chargeId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM subscription_charges
    WHERE id = ${chargeId}::uuid
    FOR UPDATE`;
  return rows.length > 0;
}

/**
 * Bloquea la suscripción y devuelve el contrato tal como queda bajo el lock: es
 * la única fuente para decidir sobre un cobro, porque la lectura previa pudo
 * quedar vieja mientras la transacción esperaba.
 */
export async function lockSubscription(
  tx: Prisma.TransactionClient,
  subscriptionId: string,
): Promise<LockedSubscription | null> {
  const rows = await tx.$queryRaw<LockedSubscription[]>`
    SELECT
      s.status AS subscription_status,
      s.current_period_start,
      s.current_period_end,
      s.pending_plan_id,
      s.pending_plan_effective_at,
      s.recontract_claimed_at,
      s.auto_renew,
      s.cancel_at_period_end,
      s.auto_charge_consent_at,
      s.auto_charge_revoked_at
    FROM "subscriptions" s
    WHERE s.id = ${subscriptionId}::uuid
    FOR UPDATE`;

  return rows[0] ?? null;
}

/**
 * Bloquea la suscripción y después el período, y devuelve el estado de ambos.
 *
 * El período se filtra por su suscripción: un identificador de otro contrato no
 * bloquea nada. La recontratación marca los períodos del contrato superado
 * `skipped` dentro de su transacción y la confirmación es su otro escritor: sin
 * este bloqueo compartido las dos leen el mismo período `pending`, una escribe
 * `paid` y la otra `skipped`, y gana la que confirme de última.
 */
export async function lockPeriod(
  tx: Prisma.TransactionClient,
  subscriptionId: string,
  periodId: string,
): Promise<LockedPeriod | null> {
  const subscription = await lockSubscription(tx, subscriptionId);
  const rows = await tx.$queryRaw<PeriodLockState[]>`
    SELECT p.status AS period_status, p.paid_at AS period_paid_at
    FROM "subscription_periods" p
    WHERE p.id = ${periodId}::uuid
      AND p."subscription_id" = ${subscriptionId}::uuid
    FOR UPDATE`;

  const period = rows[0];
  if (subscription === null || period === undefined) return null;
  return { ...subscription, ...period };
}

/** Sigue siendo una obligación abierta del contrato (ni pagada ni cerrada). */
export function isOpenPeriod(
  period: { status: SubscriptionPeriodStatus; paidAt: Date | null } | null,
): boolean {
  return (
    period !== null &&
    period.paidAt === null &&
    (period.status === SubscriptionPeriodStatus.pending ||
      period.status === SubscriptionPeriodStatus.failed)
  );
}

/**
 * Suscripción → período, solo si el período admite un cobro nuevo: abierto y
 * sin una transferencia pendiente de revisión, que es la otra forma de pagarlo.
 * La segunda consulta toma una instantánea nueva si hubo que esperar a que se
 * confirmara el reporte. Devuelve `null` cuando no lo admite; el estado
 * bloqueado, cuando sí.
 */
export async function lockPayablePeriod(
  tx: Prisma.TransactionClient,
  subscriptionId: string,
  periodId: string,
): Promise<LockedPeriod | null> {
  const locked = await lockPeriod(tx, subscriptionId, periodId);
  if (locked === null) return null;
  const open = isOpenPeriod({
    status: locked.period_status,
    paidAt: locked.period_paid_at,
  });
  if (!open) return null;
  const pending = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM subscription_transfer_reports
    WHERE period_id = ${periodId}::uuid AND status = 'pending' LIMIT 1`;
  return pending.length === 0 ? locked : null;
}
