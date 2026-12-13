import { Injectable } from '@nestjs/common';

/**
 * Capacidad de plan que habilita gestionar eventos deportivos.
 *
 * La clave es del catálogo del bloque Planes (`src/common/plans/capabilities.ts`,
 * rama `feature/cu-planes`): aquí solo se declara el código que la ruta de
 * eventos exige. Eventos no define planes ni siembra capacidades.
 */
export const EVENT_GESTIONAR_CAPABILITY = 'eventos.gestionar' as const;

export type EventCapabilityCode = typeof EVENT_GESTIONAR_CAPABILITY;

/** Token del puerto. El bloque Planes lo sustituye por su `CapabilityResolver`. */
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
 * La implementación real (`CapabilityResolver.has()`) vive en el bloque Planes.
 * Mientras esa rama no esté integrada, el proveedor por defecto deja pasar y el
 * `TODO(planes)` del evento queda documentado en ADR-008.
 */
export interface EventCapabilityPort {
  /**
   * Resuelve sin lanzar si la sede tiene la capacidad; si no, rechaza con
   * `AppError` 403 `CAPABILITY_DENIED`.
   */
  assertCapability(input: AssertEventCapabilityInput): Promise<void>;
}

/**
 * Implementación temporal mientras Planes no esté en `develop`.
 *
 * No concede permisos: los permisos de grupo los sigue decidiendo Cerbos y el
 * servicio comprueba la gestión de cada sede. Este puerto solo cubre la
 * capacidad contratada, que todavía no existe en la base de datos.
 */
@Injectable()
export class PermissiveEventCapabilityPort implements EventCapabilityPort {
  async assertCapability(): Promise<void> {
    // Intencionalmente vacío: ver ADR-008, pendiente 1.
  }
}
