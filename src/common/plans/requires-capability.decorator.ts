import { SetMetadata } from '@nestjs/common';
import { isCapabilityCode, type CapabilityCode } from './capabilities';

export const REQUIRES_CAPABILITY_METADATA_KEY = 'plans:requires-capability';

/**
 * Declara la capacidad de plan que exige una ruta.
 *
 * Es la mitad de la regla: el grupo dice *quién* es el usuario (permisos de
 * Cerbos) y el plan dice *qué* tiene contratado el establecimiento. El guard
 * `PlanCapabilityGuard` corre después de `AuthorizationGuard` y responde 403
 * antes de que el controlador se ejecute.
 *
 * La capacidad debe existir en `CAPABILITY_CATALOG`; una clave desconocida es
 * un error de programación y falla al decorar, no en la petición.
 */
export const RequiresCapability = (
  capability: CapabilityCode,
): MethodDecorator & ClassDecorator => {
  const code = typeof capability === 'string' ? capability.trim() : '';

  if (!code || !isCapabilityCode(code)) {
    throw new Error(
      `@RequiresCapability requiere una capacidad del catálogo; recibió "${String(
        capability,
      )}".`,
    );
  }

  return SetMetadata(REQUIRES_CAPABILITY_METADATA_KEY, code);
};
