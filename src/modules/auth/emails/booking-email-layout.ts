/**
 * Plantilla HTML de los correos de reserva.
 *
 * Vive fuera de `MailerService` (ADR-007: el ratchet congela el tamaño de la
 * clase) y es pura: recibe filas ya formateadas y los enlaces resueltos, así que
 * también los enlaces públicos se comprueban sin SMTP.
 */

/** Display-ready booking fields; the caller resolves timezone and currency. */
export interface BookingEmailDetails {
  publicCode: string;
  establishmentName: string;
  spaceName: string;
  startsAt: string;
  amount: string;
  address?: string | null;
  cancellationPolicy?: string | null;
}

export interface BookingEmailLayoutInput {
  title: string;
  intro: string;
  rows: Array<[string, string]>;
  footer: string;
  /** Enlace de pago; se omite cuando la reserva no tiene uno seguro. */
  actionUrl?: string;
  actionLabel?: string;
  /** Preguntas frecuentes del portal, una sola vez por correo. */
  faqUrl: string;
}

/** Filas de la reserva; dirección y política solo cuando existen. */
export function bookingEmailRows(
  details: BookingEmailDetails,
): Array<[string, string]> {
  const rows: Array<[string, string]> = [
    ['Código', details.publicCode],
    ['Espacio', details.spaceName],
    ['Sede', details.establishmentName],
    ['Fecha y hora', details.startsAt],
    ['Valor', details.amount],
  ];

  const address = details.address?.trim();
  if (address) rows.push(['Dirección', address]);

  const policy = details.cancellationPolicy?.trim();
  if (policy) rows.push(['Política de cancelación', policy]);

  return rows;
}

export function renderBookingEmailLayout(
  input: BookingEmailLayoutInput,
): string {
  const body = input.rows
    .map(
      ([label, value]) =>
        `            <tr><td style="padding:8px 12px 8px 0;font-size:13px;color:#5b6b60;vertical-align:top">${escapeHtml(label)}</td><td style="padding:8px 0;font-size:14px;color:#14231a">${escapeHtml(value)}</td></tr>`,
    )
    .join('\n');

  const action =
    input.actionUrl && input.actionLabel
      ? renderActionButton(input.actionUrl, input.actionLabel)
      : '';

  return `<!doctype html>
<html lang="es">
  <body style="margin:0;padding:24px;background:#f4f6f3;font-family:Arial,sans-serif;color:#14231a">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
      <tr><td align="center">
        <table role="presentation" width="100%" style="max-width:520px;background:#ffffff;border-radius:16px;padding:32px">
          <tr><td>
            <h1 style="font-size:22px;margin:0 0 12px">${escapeHtml(input.title)}</h1>
            <p style="font-size:15px;line-height:1.6;margin:0 0 24px">${escapeHtml(input.intro)}</p>
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 8px">
${body}
            </table>
${action}
            <p style="font-size:12px;line-height:1.6;color:#5b6b60;margin:24px 0 0">${escapeHtml(input.footer)}</p>
            <p style="font-size:12px;line-height:1.6;color:#5b6b60;margin:12px 0 0">¿Tienes dudas? Consulta las <a href="${escapeHtml(input.faqUrl)}" style="color:#14532d">preguntas frecuentes</a>.</p>
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
}

function renderActionButton(url: string, label: string): string {
  const safeUrl = escapeHtml(url);
  return `            <a href="${safeUrl}" style="display:inline-block;background:#14532d;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:bold;margin:8px 0 0">${escapeHtml(label)}</a>
            <p style="font-size:11px;line-height:1.6;color:#7b8a80;margin:16px 0 0;word-break:break-all">${safeUrl}</p>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
