/**
 * Enlaces públicos del portal que viajan en los correos transaccionales.
 *
 * Las rutas son constantes de este módulo, nunca datos del cliente: la base
 * (`PORTAL_PUBLIC_URL`, con `WEB_APP_URL` como respaldo) sale de configuración
 * y la ruta siempre es absoluta desde la raíz, igual que el resto de enlaces
 * de los correos. Así un correo no puede convertirse en un redirect abierto ni
 * en un enlace a un host arbitrario.
 */

export const PORTAL_FAQ_PATH = '/faq';
export const PORTAL_BOOKING_PAYMENT_PATH = '/pagar/reserva';

/**
 * El portal solo acepta ids de reserva con forma de UUID
 * (`/pagar/reserva/:bookingId`), así que el correo publica exactamente eso:
 * un identificador opaco, sin código público, correo, monto ni parámetros de
 * consulta que filtren información de la reserva.
 */
const BOOKING_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Preguntas frecuentes del portal público. */
export function portalFaqUrl(baseUrl: string): string {
  return new URL(PORTAL_FAQ_PATH, baseUrl).toString();
}

/**
 * Enlace de pago de una reserva pendiente.
 *
 * Devuelve `null` cuando el identificador no es un UUID: el correo se queda sin
 * botón de pago en vez de publicar una ruta construida con un valor raro.
 */
export function portalBookingPaymentUrl(
  baseUrl: string,
  bookingId: string | null | undefined,
): string | null {
  const id = bookingId?.trim();
  if (!id || !BOOKING_ID_PATTERN.test(id)) return null;

  return new URL(`${PORTAL_BOOKING_PAYMENT_PATH}/${id}`, baseUrl).toString();
}
