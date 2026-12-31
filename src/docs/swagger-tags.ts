/**
 * Client-facing Swagger tags. Every operation in the document must belong to
 * at least one of them, so the contract reads as two client sections: the
 * management portal and the mobile app. Internal server-to-server endpoints
 * (the DaviPay webhook) are marked `x-internal` and are the only exception.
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
      'Sección del portal web de gestión: autenticación web, alta de sedes y llave de transferencias, membresías, canchas, horarios, reglas de precio, agenda, reservas de sede, recaudo, pagos con tarjeta, cierre de día, avisos internos y tablero.',
  },
  {
    name: MOBILE_APP_TAG,
    description:
      'Sección de la app móvil: login y sesión, sedes recomendadas para reservar, reseñas públicas, reservas propias (efectivo, transferencia y tarjeta), pago con tarjeta, disponibilidad, recaudo de solo lectura y avisos internos. La app recibe además los push de cobro que dispara el recordatorio de la sede.',
  },
  {
    name: 'auth',
    description: 'Registro, login, sesiones, OAuth y contraseñas.',
  },
  {
    name: 'bookings',
    description:
      'Reservas de jugador y de sede, consulta de agenda, avisos internos y cambios de estado.',
  },
  {
    name: 'credits',
    description:
      'Cuentas por cobrar de la sede: créditos por reserva, abonos, cierre y export XLSX.',
  },
  {
    name: 'customers',
    description: 'Jugadores y clientes del establecimiento.',
  },
  {
    name: 'day-closes',
    description: 'Cierre diario de totales por establecimiento.',
  },
  {
    name: 'discount-codes',
    description:
      'Códigos de descuento por sede: alta, listado, desactivación y consulta pública.',
  },
  {
    name: 'promotions',
    description:
      'Promociones de la sede que asocian un código, una cancha y una vigencia.',
  },
  {
    name: 'reports',
    description:
      'Resumen mensual de la sede: recaudo por método, descuentos y reservas del mes.',
  },
  {
    name: 'dashboard',
    description: 'Tablero agregado de toda la plataforma.',
  },
  {
    name: 'establishments',
    description:
      'Establecimientos, perfil público, membresías y llave de transferencias.',
  },
  {
    name: 'leads',
    description:
      'Captación pública de sedes interesadas: formulario del sitio (`/unete`) y notificación al buzón de negocio.',
  },
  {
    name: 'payments',
    description:
      'Recaudo por método de pago, libro de pagos con tarjeta, liquidaciones y confirmación de la pasarela.',
  },
  {
    name: 'portal',
    description:
      'Alta de dueño y sede desde el portal web: registro transaccional, sede principal y catálogo público.',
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
  {
    name: 'uploads',
    description:
      'URLs firmadas para subir la foto de sede, cancha y perfil al almacenamiento configurado.',
  },
  {
    name: 'users',
    description: 'Cuentas de plataforma y su estado.',
  },
  {
    name: 'admin',
    description: 'Operaciones reservadas al platform-admin.',
  },
  {
    name: 'calls',
    description:
      'Convocatorias abiertas de jugadores: publicación, listado público y adhesión con cupo.',
  },
  {
    name: 'chat',
    description:
      'Hilos de conversación por sede y por reserva, con sus avisos in-app y push.',
  },
  {
    name: 'eventos',
    description:
      'Eventos deportivos de la sede: competencias, grupos, calendario, partidos y tabla de posiciones.',
  },
  {
    name: 'news',
    description: 'Noticias generales y de sede, con su estado de publicación.',
  },
  {
    name: 'reviews',
    description:
      'Calificaciones y reseñas de sede: estrellas, promedio publicado y reseña propia.',
  },
  {
    name: 'plans',
    description:
      'Planes y capacidades de la sede: contexto de permisos, capacidades y catálogo.',
  },
  {
    name: 'marketing',
    description:
      'Marketing del Maestro: plantillas publicitarias que se envían por WhatsApp a los clientes registrados.',
  },
  {
    name: 'shifts',
    description:
      'Turnos operativos por sede: apertura, cierre con foto, reapertura y responsable.',
  },
  {
    name: 'subscriptions',
    description:
      'Suscripción de la sede: catálogo, plan vigente, ascenso/descenso, cobros y consentimientos.',
  },
];
