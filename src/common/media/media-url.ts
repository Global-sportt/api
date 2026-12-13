/**
 * Helpers para decidir qué URL de imagen se puede guardar.
 *
 * La regla del contrato es simple: la URL que persiste la API debe venir del
 * dominio configurado del almacenamiento (`R2_PUBLIC_BASE_URL`), nunca de un
 * host arbitrario que el cliente elija. Mientras el almacenamiento no esté
 * configurado se acepta cualquier https, para no romper despliegues previos;
 * los assets empaquetados (`/static/...`) siguen permitidos siempre.
 *
 * Todas las URL de imagen editables comparten la misma regla y el mismo tope:
 * la foto de la sede (`imageUrl`), el logo (`logoUrl`), el banner
 * (`bannerUrl`), la foto de perfil del cliente (`avatarUrl`) y la imagen de
 * presentación de una cancha (`presentationImageUrl`).
 */

/** Tope de longitud de cualquier URL de imagen editable. */
export const MEDIA_URL_MAX_LENGTH = 500;

/**
 * Forma aceptada en los DTO: una URL `https` absoluta o un asset empaquetado
 * que empieza por `/` (nunca `//host`). El origen concreto se valida después
 * contra el dominio configurado con `isStoredMediaUrl`.
 */
export const MEDIA_URL_PATTERN = /^(https:\/\/[^\s]+|\/(?!\/)[^\s]*)$/;

/**
 * Normaliza la entrada de un campo de imagen: recorta y mapea vacío a `null`
 * (limpiar la imagen), sin decidir todavía si la URL es aceptable.
 */
export function normalizeMediaUrlInput(value: string | null): string | null {
  if (value === null) return null;

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Base normalizada (sin `/` final) o `null` si no hay una base utilizable. */
export function parseMediaBase(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;

  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
}

/** `true` cuando la URL puede persistirse como imagen del dominio configurado. */
export function isStoredMediaUrl(
  raw: string,
  base: string | null | undefined,
): boolean {
  const value = raw.trim();
  if (!value) return false;

  // Assets empaquetados servidos por la propia API (`/static/...`).
  if (value.startsWith('/') && !value.startsWith('//')) return true;

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (!parsed.hostname) return false;

  const normalizedBase = parseMediaBase(base);
  if (!normalizedBase) return true;

  const baseUrl = new URL(normalizedBase);
  const basePath = baseUrl.pathname.replace(/\/+$/, '');

  if (parsed.origin.toLowerCase() !== baseUrl.origin.toLowerCase()) return false;
  if (!basePath) return parsed.pathname.startsWith('/');
  if (parsed.pathname === basePath) return false;

  return parsed.pathname.startsWith(`${basePath}/`);
}

/** URL pública de un objeto, sin dobles barras. */
export function buildPublicMediaUrl(base: string, key: string): string {
  const normalizedBase = parseMediaBase(base);
  if (!normalizedBase) {
    throw new Error('R2_PUBLIC_BASE_URL no es una base https válida.');
  }

  const normalizedKey = key.replace(/^\/+/, '');
  return `${normalizedBase}/${normalizedKey}`;
}

/**
 * Una foto de perfil sólo puede apuntar a un avatar del propio usuario.
 *
 * La URL firmada siempre aterriza en `<base>/users/<userId>/avatar/...`; si el
 * cliente manda la ruta de otro usuario del mismo dominio, la ficha de la sede
 * mostraría la foto de otra cuenta. Fuera de esa ruta (assets empaquetados,
 * avatares externos de OAuth) la función no opina: la validación de dominio ya
 * decidió. Sin almacenamiento configurado no hay base contra la que comparar y
 * se conserva la regla anterior.
 */
export function isOwnUserAvatarUrl(
  raw: string,
  base: string | null | undefined,
  userId: string,
): boolean {
  const normalizedBase = parseMediaBase(base);
  if (!normalizedBase) return true;

  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return true;
  }
  if (parsed.protocol !== 'https:') return true;

  const baseUrl = new URL(normalizedBase);
  if (parsed.origin.toLowerCase() !== baseUrl.origin.toLowerCase()) return true;

  const basePath = baseUrl.pathname.replace(/\/+$/, '');
  if (basePath && parsed.pathname !== basePath && !parsed.pathname.startsWith(`${basePath}/`)) {
    return true;
  }

  const relativePath = basePath
    ? parsed.pathname.slice(basePath.length)
    : parsed.pathname;
  const avatarOwner = /^\/users\/([^/]+)\/avatar\//.exec(relativePath);
  if (!avatarOwner) return true;

  return avatarOwner[1].toLowerCase() === userId.toLowerCase();
}
