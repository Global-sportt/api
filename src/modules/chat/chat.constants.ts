/** Límites y valores estables del chat cliente ↔ sede. */

/** Longitud máxima del cuerpo de un mensaje (contrato del portal y columna). */
export const CHAT_MESSAGE_MAX_LENGTH = 1000;

/** Longitud del adelanto que se muestra en la lista de hilos. */
export const CHAT_PREVIEW_MAX_LENGTH = 140;

/** Mensajes que devuelve el detalle, los más recientes. */
export const CHAT_DETAIL_MESSAGE_LIMIT = 100;

export const CHAT_LIST_DEFAULT_LIMIT = 50;
export const CHAT_LIST_MAX_LIMIT = 100;

/**
 * Enlace estable del aviso. Es relativo a propósito: el portal y la app deciden
 * la ruta final (`/portal/chat/...`, `/app/chat/...`) sin que la API imponga una.
 */
export function chatNoticeLink(threadId: string): string {
  return `/chat/${threadId}`;
}
