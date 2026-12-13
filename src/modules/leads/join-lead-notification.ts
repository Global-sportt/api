import { escapeHtml, singleLine } from '@/common/utils/html.util';
import {
  JOIN_LEAD_SPORT_LABELS,
  type JoinLeadSport,
} from './join-lead.constants';

export interface JoinLeadNotificationData {
  businessName: string;
  city: string;
  sports: readonly JoinLeadSport[];
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  consentVersion: string;
  source: string;
}

export interface JoinLeadNotificationMeta {
  receivedAt: Date;
  traceId?: string;
}

export interface JoinLeadNotification {
  subject: string;
  text: string;
  html: string;
}

const SUBJECT_PREFIX = 'Nueva solicitud de sede';
const SUBJECT_MAX_LENGTH = 160;

function sportsLabel(sports: readonly JoinLeadSport[]): string {
  return sports.map((sport) => JOIN_LEAD_SPORT_LABELS[sport] ?? sport).join(', ');
}

/**
 * Arma la notificación interna de una solicitud de sede.
 *
 * Función pura a propósito: se prueba sin SMTP y garantiza que todo dato que
 * escribió el visitante pasa por `escapeHtml` antes de entrar en el HTML y por
 * `singleLine` en el asunto (un `\n` ahí inyectaría cabeceras de correo).
 */
export function buildJoinLeadNotification(
  data: JoinLeadNotificationData,
  meta: JoinLeadNotificationMeta,
): JoinLeadNotification {
  const subject = singleLine(`${SUBJECT_PREFIX}: ${data.businessName}`).slice(
    0,
    SUBJECT_MAX_LENGTH,
  );
  const receivedAt = meta.receivedAt.toISOString();
  const sports = sportsLabel(data.sports);

  const rows: Array<[string, string]> = [
    ['Negocio', data.businessName],
    ['Ciudad', data.city],
    ['Deportes', sports],
    ['Contacto', data.contactName],
    ['Correo', data.contactEmail],
    ['Teléfono', data.contactPhone],
    ['Consentimiento', `Aceptado (versión ${data.consentVersion})`],
    ['Origen', data.source],
    ['Recibida', receivedAt],
  ];

  if (meta.traceId) {
    rows.push(['Traza', meta.traceId]);
  }

  const text = [
    'Solicitud de sede recibida desde el sitio público.',
    '',
    ...rows.map(([label, value]) => `${label}: ${singleLine(value)}`),
    '',
    'Responde a este correo para contactar a la sede interesada.',
  ].join('\n');

  const htmlRows = rows
    .map(
      ([label, value]) =>
        `        <tr><td style="padding:6px 12px 6px 0;color:#5b6b60">${escapeHtml(
          label,
        )}</td><td style="padding:6px 0"><strong>${escapeHtml(value)}</strong></td></tr>`,
    )
    .join('\n');

  const html = `<!doctype html>
<html lang="es">
  <body style="margin:0;padding:24px;background:#f4f6f3;font-family:Arial,sans-serif;color:#14231a">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
      <tr><td align="center">
        <table role="presentation" width="100%" style="max-width:560px;background:#ffffff;border-radius:16px;padding:32px">
          <tr><td>
            <h1 style="font-size:20px;margin:0 0 12px">Nueva solicitud de sede</h1>
            <p style="font-size:14px;line-height:1.6;margin:0 0 20px;color:#5b6b60">
              Recibida desde el formulario público del sitio.
            </p>
            <table role="presentation" style="font-size:14px;line-height:1.5">
${htmlRows}
            </table>
            <p style="font-size:12px;line-height:1.6;color:#7b8a80;margin:24px 0 0">
              Responde a este correo para contactar a la sede interesada.
            </p>
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;

  return { subject, text, html };
}
