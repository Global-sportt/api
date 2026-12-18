import type { PermissionMap } from '@/common/authz/authorization.types';

/** Respuesta de un beneficio: la capacidad y el texto que ve el usuario. */
export interface PlanBenefitResponse {
  capability: string;
  label: string;
}

/** Plan con sus beneficios, en el orden estable de la capacidad. */
export interface PlanResponse {
  id: string;
  name: string;
  benefits: PlanBenefitResponse[];
}

/** Capacidad del catálogo que el Maestro puede asignar a un plan. */
export interface PlanCapabilityResponse {
  code: string;
  name: string;
  description: string;
}

/**
 * Contexto de autorización de una sede: lo que puede el usuario y lo que tiene
 * contratado el establecimiento.
 *
 * `permissions` son las claves del grupo con su alcance (own/establishment/
 * platform); `capabilities` son las claves del plan. Van en listas distintas a
 * propósito: el cliente las evalúa por separado y nunca suma una capacidad al
 * mapa de permisos.
 */
export interface EstablishmentCapabilitiesResponse {
  establishmentId: string;
  plan: {
    id: string;
    name: string;
  };
  permissions: PermissionMap;
  capabilities: string[];
}
