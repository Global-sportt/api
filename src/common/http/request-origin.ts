/**
 * Exact-origin helpers shared by CORS, the browser guard and the environment
 * validation. Everything here is pure: a configured origin is either an exact
 * `scheme://host[:port]` or it is rejected, so no wildcard, path, credential or
 * subdomain pattern can ever reach `enableCors`.
 */

export const SEC_FETCH_SITES = [
  'same-origin',
  'same-site',
  'none',
  'cross-site',
] as const;

export type SecFetchSite = (typeof SEC_FETCH_SITES)[number];

export const SEC_FETCH_MODES = [
  'cors',
  'navigate',
  'no-cors',
  'same-origin',
  'websocket',
] as const;

export type SecFetchMode = (typeof SEC_FETCH_MODES)[number];

/**
 * `Sec-Fetch-Dest` values the Fetch standard defines. The portal talks to the
 * API with `fetch`, which sends `empty`; anything in `SUBRESOURCE_DESTS` is a
 * browser loading the response as a subresource, never a portal API call.
 */
export const SUBRESOURCE_DESTS = [
  'audio',
  'audioworklet',
  'font',
  'embed',
  'frame',
  'iframe',
  'image',
  'manifest',
  'object',
  'paintworklet',
  'report',
  'script',
  'serviceworker',
  'sharedworker',
  'style',
  'track',
  'video',
  'worker',
  'xslt',
] as const;

export const SUBRESOURCE_DEST_SET: ReadonlySet<string> = new Set(
  SUBRESOURCE_DESTS,
);

export const DOCUMENT_DEST = 'document';
export const EMPTY_DEST = 'empty';

const KNOWN_DESTS: ReadonlySet<string> = new Set([
  ...SUBRESOURCE_DESTS,
  DOCUMENT_DEST,
  EMPTY_DEST,
  'json',
  'webidentity',
]);

export function readHeaderValue(
  headers: Record<string, unknown> | undefined,
  name: string,
): string | undefined {
  const raw = headers?.[name];
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    const first = raw.find((value): value is string => typeof value === 'string');
    return first;
  }
  return undefined;
}

/**
 * Normalises a configured or received origin to `scheme://host[:port]`.
 * Returns null for anything that is not an exact origin: wildcards (`*`,
 * `*.example.com`), paths, queries, fragments, userinfo or opaque origins.
 */
export function normalizeOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  // Un comodín nunca es un origen exacto, aunque `new URL` lo acepte como host.
  if (trimmed.includes('*')) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return null;

  return `${url.protocol}//${url.host}`.toLowerCase();
}

export interface ParsedOriginList {
  origins: string[];
  /** Entradas que no son un origen exacto; el arranque falla si hay alguna. */
  invalid: string[];
}

export function parseOriginList(raw: string): ParsedOriginList {
  const origins: string[] = [];
  const invalid: string[] = [];

  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (trimmed === '') continue;
    const normalized = normalizeOrigin(trimmed);
    if (normalized) {
      origins.push(normalized);
    } else {
      invalid.push(trimmed);
    }
  }

  return { origins: Array.from(new Set(origins)), invalid };
}

export interface SecFetchMetadata {
  /** True when the client sent at least one `Sec-Fetch-*` header. */
  present: boolean;
  /** False when a header is present but carries a value the standard forbids. */
  valid: boolean;
  site?: SecFetchSite;
  mode?: SecFetchMode;
  dest?: string;
  invalidHeader?: string;
  invalidValue?: string;
}

/**
 * Reads the browser provenance headers. Absent headers are not an error: a
 * native app, a server-to-server webhook or the e2e suite never send them, and
 * the API must not require browser metadata to identify its own clients.
 */
export function readSecFetchMetadata(
  headers: Record<string, unknown> | undefined,
): SecFetchMetadata {
  const site = readHeaderValue(headers, 'sec-fetch-site');
  const mode = readHeaderValue(headers, 'sec-fetch-mode');
  const dest = readHeaderValue(headers, 'sec-fetch-dest');
  const present = site !== undefined || mode !== undefined || dest !== undefined;

  if (!present) return { present: false, valid: true };

  const metadata: SecFetchMetadata = {
    present: true,
    valid: true,
    site: undefined,
    mode: undefined,
    dest: undefined,
  };

  if (site !== undefined) {
    const parsed = site.trim().toLowerCase();
    if ((SEC_FETCH_SITES as readonly string[]).includes(parsed)) {
      metadata.site = parsed as SecFetchSite;
    } else {
      metadata.valid = false;
      metadata.invalidHeader = 'sec-fetch-site';
      metadata.invalidValue = site;
    }
  }

  if (mode !== undefined) {
    const parsed = mode.trim().toLowerCase();
    if ((SEC_FETCH_MODES as readonly string[]).includes(parsed)) {
      metadata.mode = parsed as SecFetchMode;
    } else {
      metadata.valid = false;
      metadata.invalidHeader ??= 'sec-fetch-mode';
      metadata.invalidValue ??= mode;
    }
  }

  if (dest !== undefined) {
    const parsed = dest.trim().toLowerCase();
    if (KNOWN_DESTS.has(parsed)) {
      metadata.dest = parsed;
    } else {
      metadata.valid = false;
      metadata.invalidHeader ??= 'sec-fetch-dest';
      metadata.invalidValue ??= dest;
    }
  }

  return metadata;
}

/**
 * Un navegador moderno siempre envía `Sec-Fetch-*`; una app nativa, un webhook
 * o un cliente de pruebas, no. La evidencia la aporta la petición, nunca un
 * campo del body: el `client` que declara el llamante no se usa como prueba.
 */
export function hasBrowserEvidence(
  headers: Record<string, unknown> | undefined,
): boolean {
  return readSecFetchMetadata(headers).present;
}
