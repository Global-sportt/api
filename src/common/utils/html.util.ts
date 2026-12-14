/**
 * Escape de texto para insertarlo en HTML (contenido o atributos).
 *
 * Todo dato que provenga de una petición pública debe pasar por aquí antes de
 * llegar a una plantilla: evita que el HTML del correo ejecute o rompa el
 * marcado con el contenido que escribió el formulario.
 */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Colapsa saltos de línea y espacios repetidos.
 *
 * Se usa en asuntos de correo: un `\r` o `\n` dentro del asunto permite
 * inyectar cabeceras adicionales en el mensaje.
 */
export function singleLine(value: string): string {
  return value.replaceAll(/[\r\n\t]+/g, ' ').replaceAll(/\s{2,}/g, ' ').trim();
}
