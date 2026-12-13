/**
 * Contrato del formulario público de sedes interesadas (`/unete` del sitio).
 *
 * Los slugs replican `ESTABLISHMENT_SPORT_VALUES` del cliente
 * (`src/lib/establishmentSport.ts`): si un slug cambia en un lado y no en el
 * otro, el formulario real empieza a responder 400.
 */
export const JOIN_LEAD_SPORTS = [
  'futbol',
  'futsal',
  'microfutbol',
  'padel',
  'baloncesto',
  'voleibol',
  'tenis',
  'natacion',
] as const;

export type JoinLeadSport = (typeof JOIN_LEAD_SPORTS)[number];

export const JOIN_LEAD_SPORT_LABELS: Record<JoinLeadSport, string> = {
  futbol: 'Fútbol',
  futsal: 'Futsal',
  microfutbol: 'Microfútbol',
  padel: 'Pádel',
  baloncesto: 'Baloncesto',
  voleibol: 'Voleibol',
  tenis: 'Tenis',
  natacion: 'Natación',
};

/** Límites del formulario del cliente; la API no debe ser más estricta. */
export const JOIN_LEAD_LIMITS = {
  businessName: { min: 2, max: 120 },
  city: { min: 2, max: 80 },
  contactName: { min: 2, max: 120 },
  contactPhone: { min: 7, max: 40 },
  contactEmail: 254,
  sports: 8,
  consentVersion: 16,
  source: 80,
} as const;

/**
 * Versión del aviso de tratamiento de datos que envía el cliente en
 * `consentVersion` (`JOIN_CONSENT_VERSION` en `src/public/joinLead.ts`). La API
 * la compara con `LEADS_CONSENT_VERSION`: si el aviso cambia, ambos lados se
 * actualizan a la vez y una solicitud con la versión vieja se rechaza en vez de
 * aceptar un consentimiento que no corresponde.
 */
export const JOIN_LEAD_DEFAULT_CONSENT_VERSION = '0.1';

/** Formato aceptado de versión de consentimiento (`0.1`, `1.0.2`). */
export const JOIN_LEAD_CONSENT_VERSION_PATTERN = /^\d+\.\d+(\.\d+)?$/;

/** Origen del formulario (`web:/unete`). Se acota para que no sea texto libre. */
export const JOIN_LEAD_SOURCE_PATTERN = /^[a-z][a-z0-9+.-]*:\/[\w./-]{1,63}$/i;

/** Teléfonos con dígitos, espacios y separadores habituales. */
export const JOIN_LEAD_PHONE_PATTERN = /^\+?[0-9][0-9\s().-]{5,38}$/;

/** Rechaza caracteres de control (NUL, CR/LF, tab, DEL) en textos libres. */
export const JOIN_LEAD_CONTROL_CHARS_PATTERN = /^[^\u0000-\u001F\u007F]*$/;

/** Ventana de deduplicación de envíos idénticos. */
export const JOIN_LEAD_DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

/** Tope de huellas en memoria para acotar el consumo del proceso. */
export const JOIN_LEAD_MAX_TRACKED_FINGERPRINTS = 1000;
