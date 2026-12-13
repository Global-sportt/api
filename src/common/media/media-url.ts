/**
 * Helpers para decidir qué URL de imagen se puede guardar.
 *
 * La regla del contrato es simple: la URL que persiste la API debe venir del
 * dominio configurado del almacenamiento (`R2_PUBLIC_BASE_URL`), nunca de un
 * host arbitrario que el cliente elija. Mientras el almacenamiento no esté
 * configurado se acepta cualquier https, para no romper despliegues previos;
 * los assets empaquetados (`/static/...`) siguen permitidos siempre.
 */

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
