import { PermissionScope } from '@prisma/client';

export interface PermissionDefinition {
  code: string;
  resource: string;
  action: string;
  allowedScopes: readonly PermissionScope[];
  isSensitive: boolean;
}

function platformUserPermission(
  action: string,
  code: string,
  isSensitive: boolean,
): PermissionDefinition {
  return {
    code,
    resource: 'user',
    action,
    allowedScopes: [PermissionScope.platform],
    isSensitive,
  };
}

/**
 * Catálogo congelado de permisos (Gate 0, Q2).
 *
 * El código es `recurso:acción` y `allowedScopes` es la lista de alcances que
 * la base de datos acepta para una concesión de ese permiso.
 */
export const PERMISSION_CATALOG = [
  {
    code: 'establishment:read',
    resource: 'establishment',
    action: 'read',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: false,
  },
  {
    code: 'establishment:create',
    resource: 'establishment',
    action: 'create',
    allowedScopes: [PermissionScope.platform],
    isSensitive: false,
  },
  {
    code: 'establishment:update',
    resource: 'establishment',
    action: 'update',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: false,
  },
  {
    /**
     * Rotar o limpiar la llave de transferencias. Es sensible porque la llave
     * habilita el flujo de pago por transferencia y se congela en cada reserva;
     * no se concede a `staff`.
     */
    code: 'establishment:transfer-key',
    resource: 'establishment',
    action: 'transfer-key',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: true,
  },
  {
    code: 'establishment:suspend',
    resource: 'establishment',
    action: 'suspend',
    allowedScopes: [PermissionScope.platform],
    isSensitive: true,
  },
  {
    code: 'membership:read',
    resource: 'membership',
    action: 'read',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: false,
  },
  {
    code: 'membership:manage',
    resource: 'membership',
    action: 'manage',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: true,
  },
  {
    code: 'space:read',
    resource: 'space',
    action: 'read',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: false,
  },
  {
    code: 'space:create',
    resource: 'space',
    action: 'create',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: false,
  },
  {
    code: 'space:update',
    resource: 'space',
    action: 'update',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: false,
  },
  {
    code: 'space:delete',
    resource: 'space',
    action: 'delete',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: true,
  },
  {
    code: 'schedule:read',
    resource: 'schedule',
    action: 'read',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: false,
  },
  {
    code: 'schedule:manage',
    resource: 'schedule',
    action: 'manage',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: true,
  },
  {
    code: 'price:read',
    resource: 'price',
    action: 'read',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: false,
  },
  {
    code: 'price:manage',
    resource: 'price',
    action: 'manage',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: true,
  },
  {
    code: 'booking:read',
    resource: 'booking',
    action: 'read',
    allowedScopes: [
      PermissionScope.own,
      PermissionScope.establishment,
      PermissionScope.platform,
    ],
    isSensitive: false,
  },
  {
    code: 'booking:create',
    resource: 'booking',
    action: 'create',
    allowedScopes: [
      PermissionScope.own,
      PermissionScope.establishment,
      PermissionScope.platform,
    ],
    isSensitive: false,
  },
  {
    code: 'booking:cancel',
    resource: 'booking',
    action: 'cancel',
    allowedScopes: [
      PermissionScope.own,
      PermissionScope.establishment,
      PermissionScope.platform,
    ],
    isSensitive: false,
  },
  {
    /**
     * Aprobar una reserva desde el aviso operativo. Es una transición de
     * estado privilegiada: no se concede a `own` ni reemplaza a
     * `booking:manage` en `PATCH .../status`.
     */
    code: 'booking:confirm',
    resource: 'booking',
    action: 'confirm',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: true,
  },
  {
    code: 'booking:manage',
    resource: 'booking',
    action: 'manage',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: true,
  },
  {
    /**
     * Leer el chat cliente ↔ sede. El cliente solo su propio hilo (`own`); el
     * personal y el dueño, la bandeja de su sede (`establishment`).
     */
    code: 'chat:read',
    resource: 'chat',
    action: 'read',
    allowedScopes: [
      PermissionScope.own,
      PermissionScope.establishment,
      PermissionScope.platform,
    ],
    isSensitive: false,
  },
  {
    /**
     * Enviar mensajes de chat. El alcance `establishment` autoriza a responder
     * en la sede; la regla de objeto del servicio limita los hilos de reserva
     * al responsable de la reserva o al dueño.
     */
    code: 'chat:send',
    resource: 'chat',
    action: 'send',
    allowedScopes: [
      PermissionScope.own,
      PermissionScope.establishment,
      PermissionScope.platform,
    ],
    isSensitive: false,
  },
  {
    code: 'report:read',
    resource: 'report',
    action: 'read',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: false,
  },
  {
    /**
     * Reading the card payment ledger and its settlement state. It reuses the
     * recaudo audience: owner and staff already see the money ledger with
     * `report:read`.
     */
    code: 'payment:read',
    resource: 'payment',
    action: 'read',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: false,
  },
  {
    /**
     * Grouping card payments into a payout batch and marking it as paid. The
     * platform holds the money and transfers it to the venue, so only the
     * platform scope gets it.
     */
    code: 'payment:settle',
    resource: 'payment',
    action: 'settle',
    allowedScopes: [PermissionScope.platform],
    isSensitive: true,
  },
  {
    code: 'day:close',
    resource: 'day',
    action: 'close',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: true,
  },
  {
    /**
     * Consultar las cuentas por cobrar de la sede y su historial de abonos.
     * Reutiliza la audiencia de recaudo: quien ya ve el ledger de pagos puede
     * ver los saldos pendientes.
     */
    code: 'credit:read',
    resource: 'credit',
    action: 'read',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: false,
  },
  /**
   * Turnos operativos por sede. Leer el cuadrante lo puede hacer también
   * `staff`; abrir, cerrar, reabrir y reasignar responsable quedan para dueño
   * y plataforma (la política Cerbos distingue reabrir/reasignar).
   */
  {
    code: 'shift:read',
    resource: 'shift',
    action: 'read',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: false,
  },
  {
    /**
     * Abrir un crédito, registrar abonos y cerrarlo. Es sensible porque crea
     * asientos de dinero: no se concede a `own`.
     */
    code: 'credit:manage',
    resource: 'credit',
    action: 'manage',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: true,
  },
  {
    code: 'shift:open',
    resource: 'shift',
    action: 'open',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: true,
  },
  {
    code: 'shift:close',
    resource: 'shift',
    action: 'close',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: true,
  },
  {
    code: 'shift:reopen',
    resource: 'shift',
    action: 'reopen',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: true,
  },
  {
    code: 'shift:reassign',
    resource: 'shift',
    action: 'reassign',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: true,
  },
  platformUserPermission('read', 'user:read', false),
  platformUserPermission('reset-password', 'user:reset-password', true),
  {
    code: 'user:block',
    resource: 'user',
    action: 'block',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: true,
  },
  // Lectura comercial desde la cuenta del usuario, sin permisos sobre una sede.
  {
    code: 'plan:read',
    resource: 'plan',
    action: 'read',
    allowedScopes: [PermissionScope.own, PermissionScope.platform],
    isSensitive: false,
  },
  /**
   * Administrar el catálogo de planes y sus beneficios. Es de plataforma
   * (Maestro): un plan no pertenece a una sede, se le asigna a muchas.
   */
  {
    code: 'plan:manage',
    resource: 'plan',
    action: 'manage',
    allowedScopes: [PermissionScope.platform],
    isSensitive: false,
  },
  /**
   * Marketing del Maestro: campañas publicitarias que se envían por WhatsApp a
   * los clientes registrados. Es de plataforma y sensible porque escribe a
   * todos los clientes en nombre de Global Sport y consume la API de WhatsApp.
   */
  {
    code: 'marketing:manage',
    resource: 'marketing',
    action: 'manage',
    allowedScopes: [PermissionScope.platform],
    isSensitive: true,
  },
  /**
   * Noticias generales (sin sede) y noticias de la sede. Publicar una noticia
   * de sede exige además la capacidad `noticias.crear` del plan; el Maestro
   * publica las generales con alcance de plataforma.
   */
  {
    code: 'news:create',
    resource: 'news',
    action: 'create',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: false,
  },
  {
    code: 'news:read',
    resource: 'news',
    action: 'read',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: false,
  },
  /**
   * Convocatorias: el jugador las lanza sobre una reserva propia y otros
   * jugadores se adhieren. La capacidad `convocatorias.lanzar` se valida
   * aparte, en el plan de la sede de la reserva.
   */
  {
    code: 'call:create',
    resource: 'call',
    action: 'create',
    allowedScopes: [PermissionScope.own, PermissionScope.platform],
    isSensitive: false,
  },
  {
    code: 'call:read',
    resource: 'call',
    action: 'read',
    allowedScopes: [
      PermissionScope.own,
      PermissionScope.establishment,
      PermissionScope.platform,
    ],
    isSensitive: false,
  },
  {
    code: 'call:join',
    resource: 'call',
    action: 'join',
    allowedScopes: [PermissionScope.own, PermissionScope.platform],
    isSensitive: false,
  },
  {
    /**
     * Lectura de eventos deportivos. `own` cubre las rutas del jugador
     * (`/me/eventos/...` y el alta de su equipo); `establishment` cubre la
     * administración de la sede y `platform` la supervisión.
     */
    code: 'eventos:read',
    resource: 'eventos',
    action: 'read',
    allowedScopes: [
      PermissionScope.own,
      PermissionScope.establishment,
      PermissionScope.platform,
    ],
    isSensitive: false,
  },
  {
    /**
     * Inscripción self-service: crear equipo, unirse a uno público, solicitar
     * ingreso a uno privado e inscribirse en una competencia individual. El
     * alcance `own` se valida contra el `userId` del actor y el servicio
     * comprueba además la visibilidad del equipo.
     */
    code: 'eventos:register',
    resource: 'eventos',
    action: 'register',
    allowedScopes: [
      PermissionScope.own,
      PermissionScope.establishment,
      PermissionScope.platform,
    ],
    isSensitive: false,
  },
  {
    /** Crear y configurar competencias de la sede. */
    code: 'eventos:create',
    resource: 'eventos',
    action: 'create',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: false,
  },
  {
    /**
     * Operar el torneo: grupos, asignaciones, partidos, resultados, estados de
     * inscripción y registro manual de pagos. Es sensible porque altera la
     * competencia y el dinero.
     */
    code: 'eventos:manage',
    resource: 'eventos',
    action: 'manage',
    allowedScopes: [PermissionScope.establishment, PermissionScope.platform],
    isSensitive: true,
  },
] as const satisfies readonly PermissionDefinition[];

export type PermissionCode = (typeof PERMISSION_CATALOG)[number]['code'];

export const PERMISSION_CODES: PermissionCode[] = PERMISSION_CATALOG.map(
  (permission) => permission.code,
);

export const PLAYER_GROUP_SLUG = 'player';
export const PLATFORM_ADMIN_GROUP_SLUG = 'platform-admin';
export const OWNER_GROUP_SLUG = 'owner';
export const STAFF_GROUP_SLUG = 'staff';

/**
 * Marcadores estables de los grupos de sistema (columna
 * `security_groups.system_key`). Son inmutables y no dependen del slug, que
 * puede renombrarse. La base de datos valida la correspondencia con `scope` y
 * el trigger Q8 identifica platform-admin por `global:platform-admin`.
 */
export const SYSTEM_KEY_PLAYER = 'global:player';
export const SYSTEM_KEY_PLATFORM_ADMIN = 'global:platform-admin';
export const SYSTEM_KEY_OWNER = 'establishment:owner';
export const SYSTEM_KEY_STAFF = 'establishment:staff';

export const PLAYER_GRANT_CODES: PermissionCode[] = [
  'plan:read',
  'booking:read',
  'booking:create',
  'booking:cancel',
  'chat:read',
  'chat:send',
  'call:create',
  'call:read',
  'call:join',
  'eventos:read',
  'eventos:register',
];

export const PLATFORM_ADMIN_GRANT_CODES: PermissionCode[] = [...PERMISSION_CODES];

export const OWNER_GRANT_CODES: PermissionCode[] = [
  'establishment:read',
  'establishment:update',
  'establishment:transfer-key',
  'membership:read',
  'membership:manage',
  'space:read',
  'space:create',
  'space:update',
  'space:delete',
  'schedule:read',
  'schedule:manage',
  'price:read',
  'price:manage',
  'booking:read',
  'booking:create',
  'booking:cancel',
  'booking:confirm',
  'booking:manage',
  'report:read',
  'payment:read',
  'day:close',
  'credit:read',
  'credit:manage',
  'shift:read',
  'shift:open',
  'shift:close',
  'shift:reopen',
  'shift:reassign',
  'user:block',
  'chat:read',
  'chat:send',
  'news:read',
  'news:create',
  'eventos:read',
  'eventos:create',
  'eventos:manage',
];

export const STAFF_GRANT_CODES: PermissionCode[] = [
  'establishment:read',
  'space:read',
  'schedule:read',
  'price:read',
  'booking:read',
  'booking:create',
  'booking:cancel',
  'booking:confirm',
  'booking:manage',
  'report:read',
  'payment:read',
  'day:close',
  'credit:read',
  'credit:manage',
  'shift:read',
  'shift:close',
  'chat:read',
  'chat:send',
  'news:read',
  'eventos:read',
  'eventos:create',
  'eventos:manage',
];
