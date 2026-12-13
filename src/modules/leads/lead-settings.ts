import type { Env } from '@/config/env';

export interface LeadSettings {
  /** Buzones de negocio configurados; vacío si el despliegue no los define. */
  recipients: string[];
  /** Versión del aviso de tratamiento que la API acepta. */
  consentVersion: string;
}

type LeadEnv = Pick<Env, 'LEADS_NOTIFY_TO' | 'LEADS_CONSENT_VERSION'>;

/**
 * Lee la configuración de captación desde las variables de entorno.
 *
 * Vive fuera de `AppConfigService` para no engordar esa clase (presupuesto de
 * arquitectura) y porque el formato de la lista es una decisión de este
 * endpoint: `LEADS_NOTIFY_TO` admite varios correos separados por coma, sin
 * duplicados y sin importar mayúsculas.
 */
export function readLeadSettings(env: LeadEnv): LeadSettings {
  const raw = env.LEADS_NOTIFY_TO ?? '';

  return {
    recipients: Array.from(
      new Set(
        raw
          .split(',')
          .map((value) => value.trim().toLowerCase())
          .filter((value) => value.length > 0),
      ),
    ),
    consentVersion: env.LEADS_CONSENT_VERSION,
  };
}
