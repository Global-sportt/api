/**
 * Catálogo de capacidades de la aplicación.
 *
 * Una capacidad es una clave estable que una ruta declara con
 * `@RequiresCapability(...)`. No es un permiso de usuario: no vive en Cerbos ni
 * en los grupos, vive en el plan del establecimiento. El controlador nunca
 * compara nombres de plan; solo existen estas claves.
 *
 * El catálogo es la fuente de verdad del seed y del endpoint del Maestro: un
 * beneficio solo puede apuntar a una capacidad listada aquí.
 */
export interface CapabilityDefinition {
  /** Clave estable que declaran las rutas, p. ej. `eventos.gestionar`. */
  code: string;
  /** Nombre corto para el catálogo. */
  name: string;
  /** Texto de ayuda para el Maestro y los clientes. */
  description: string;
}

export const CAPABILITY_CATALOG = [
  {
    code: 'eventos.gestionar',
    name: 'Eventos deportivos',
    description:
      'Crear competencias, inscripciones y tablas de posiciones del establecimiento.',
  },
  {
    code: 'noticias.crear',
    name: 'Noticias',
    description: 'Publicar noticias del establecimiento.',
  },
  {
    code: 'convocatorias.lanzar',
    name: 'Convocatorias',
    description: 'Lanzar convocatorias a jugadores.',
  },
] as const satisfies readonly CapabilityDefinition[];

export type CapabilityCode = (typeof CAPABILITY_CATALOG)[number]['code'];

export const CAPABILITY_CODES: CapabilityCode[] = CAPABILITY_CATALOG.map(
  (capability) => capability.code,
);

const CAPABILITY_CODE_SET = new Set<string>(CAPABILITY_CODES);

export function isCapabilityCode(value: string): value is CapabilityCode {
  return CAPABILITY_CODE_SET.has(value);
}

/** Slug de la capa gratuita; es el default de `establishments.plan_id`. */
export const FREE_PLAN_ID = 'free';

export interface PlanSeedBenefit {
  capability: CapabilityCode;
  /** Texto visible del beneficio. */
  label: string;
}

export interface PlanSeedDefinition {
  id: string;
  name: string;
  benefits: readonly PlanSeedBenefit[];
}

/**
 * Planes iniciales. Negocio puede cambiarlos después con el endpoint del
 * Maestro; el seed solo garantiza que la capa gratuita exista y que básico y
 * premium enciendan `eventos.gestionar`.
 */
export const PLAN_SEED: readonly PlanSeedDefinition[] = [
  {
    id: FREE_PLAN_ID,
    name: 'Gratuito',
    benefits: [],
  },
  {
    id: 'basic',
    name: 'Básico',
    benefits: [
      {
        capability: 'eventos.gestionar',
        label: 'Crear competencias, inscripciones y tablas de posiciones',
      },
      {
        capability: 'noticias.crear',
        label: 'Publicar noticias del establecimiento',
      },
    ],
  },
  {
    id: 'premium',
    name: 'Premium',
    benefits: [
      {
        capability: 'eventos.gestionar',
        label: 'Crear competencias, inscripciones y tablas de posiciones',
      },
      {
        capability: 'noticias.crear',
        label: 'Publicar noticias del establecimiento',
      },
      {
        capability: 'convocatorias.lanzar',
        label: 'Lanzar convocatorias a jugadores',
      },
    ],
  },
];
