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

/**
 * Capacidades del plan activo de un establecimiento.
 *
 * Es una lista aparte de los permisos del usuario: los permisos responden
 * *quién* puede hacer algo y esta lista responde *qué* tiene contratado la
 * sede. El cliente las consume por separado y nunca las suma al mapa de
 * permisos.
 */
export interface EstablishmentCapabilitiesResponse {
  establishmentId: string;
  plan: {
    id: string;
    name: string;
  };
  capabilities: string[];
}
