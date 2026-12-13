import type { AppLogger } from '@/common/logging/app-logger.service';

/**
 * Registro de auditoría de las acciones sobre reservas. Es una función libre
 * para que cualquier colaborador del módulo emita el mismo evento sin repetir
 * el envoltorio del logger ni añadir métodos a la clase que lo usa.
 */
export function logBookingAudit(
  logger: AppLogger,
  event: string,
  fields: Record<string, unknown>,
): void {
  logger.raw.info(
    {
      event,
      ...fields,
      decision: 'allow',
    },
    event,
  );
}
