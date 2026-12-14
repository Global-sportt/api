/**
 * Capacidad de plan que habilita gestionar eventos deportivos.
 *
 * La clave es del catálogo del bloque Planes (`src/common/plans/capabilities.ts`):
 * aquí solo se declara el código que la ruta de eventos exige. Eventos no define
 * planes ni siembra capacidades.
 */
export const EVENT_GESTIONAR_CAPABILITY = 'eventos.gestionar' as const;

export type EventCapabilityCode = typeof EVENT_GESTIONAR_CAPABILITY;

/** Token del puerto. El bloque Planes lo implementa con su `CapabilityResolver`. */
export const EVENT_CAPABILITY_PORT = Symbol('EVENT_CAPABILITY_PORT');

export interface AssertEventCapabilityInput {
  actorId: string;
  establishmentId: string;
  capability: EventCapabilityCode;
}

/**
 * Puerto de capacidades de plan para el módulo de eventos.
 *
 * Es de servicio y no solo de guard porque una competencia puede jugarse en
 * varias sedes: la sede de la ruta es una sola, las demás vienen en el cuerpo,
 * y la capacidad hay que comprobarla **por sede**.
 *
 * La implementación real es `PlanEventCapabilityAdapter`, que delega en
 * `CapabilityResolver.resolve()` del bloque Planes. No existe implementación
 * permisiva: sin capacidad contratada la petición se rechaza.
 */
export interface EventCapabilityPort {
  /**
   * Resuelve sin lanzar si la sede tiene la capacidad; si no, rechaza con
   * `AppError` 403 `CAPABILITY_DENIED`.
   */
  assertCapability(input: AssertEventCapabilityInput): Promise<void>;
}
