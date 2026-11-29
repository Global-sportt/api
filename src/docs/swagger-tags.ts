/**
 * Client-facing Swagger tags. Every operation in the document must belong to
 * at least one of them so the contract can be read as two independent
 * sections: the management portal and the mobile app.
 */
export const PORTAL_WEB_TAG = 'Portal web';
export const MOBILE_APP_TAG = 'App móvil';

export const CLIENT_TAGS = [PORTAL_WEB_TAG, MOBILE_APP_TAG] as const;

export type ClientTag = (typeof CLIENT_TAGS)[number];

export interface SwaggerTagDefinition {
  name: string;
  description: string;
}

/**
 * Root-level tags in display order. Swagger UI renders the declared tags in
 * this order (there is no alphabetical sorter), so the two client sections
 * come first and the module tags act as a finer index after them.
 */
export const SWAGGER_TAGS: readonly SwaggerTagDefinition[] = [
  {
    name: PORTAL_WEB_TAG,
    description:
      'Sección del portal web de gestión: autenticación web, establecimientos (admin, me y tenant), membresías, canchas, horarios, reglas de precio, agenda, reservas de sede, cierre de día y tablero.',
  },
  {
    name: MOBILE_APP_TAG,
    description:
      'Sección de la app móvil: autenticación, perfil, reservas propias, cancelación y disponibilidad pública.',
  },
  {
    name: 'auth',
    description: 'Registro, login, sesiones, OAuth y contraseñas.',
  },
  {
    name: 'bookings',
    description:
      'Reservas de jugador y de sede, consulta de agenda y cambios de estado.',
  },
  {
    name: 'day-closes',
    description: 'Cierre diario de totales por establecimiento.',
  },
  {
    name: 'dashboard',
    description: 'Tablero agregado de toda la plataforma.',
  },
  {
    name: 'establishments',
    description:
      'Establecimientos, perfil público y membresías del equipo.',
  },
  {
    name: 'price-rules',
    description: 'Reglas de precio por cancha.',
  },
  {
    name: 'schedule',
    description: 'Horarios semanales y excepciones por cancha.',
  },
  {
    name: 'spaces',
    description: 'Canchas y disponibilidad.',
  },
];
