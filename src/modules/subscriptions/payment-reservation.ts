import type { Prisma } from '@prisma/client';

/** El reporte de transferencia bloquea el mismo período. La segunda consulta
 * toma una instantánea nueva si hubo que esperar a que se confirmara el reporte. */
export async function lockPayablePeriod(tx: Prisma.TransactionClient, periodId: string) {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM subscription_periods
    WHERE id = ${periodId}::uuid AND status IN ('pending', 'failed') AND paid_at IS NULL
    FOR UPDATE`;
  if (!locked.length) return false;
  const pending = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM subscription_transfer_reports
    WHERE period_id = ${periodId}::uuid AND status = 'pending' LIMIT 1`;
  return pending.length === 0;
}
