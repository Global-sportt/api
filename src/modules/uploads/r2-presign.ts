import { createHash, createHmac } from 'node:crypto';

/**
 * Firma SigV4 (query string) para subir un objeto a R2/S3 sin SDK.
 *
 * Por qué a mano: la API no necesita un cliente completo del proveedor, sólo
 * una URL PUT de vida corta. Firmar localmente mantiene las llaves en el
 * servidor (la respuesta nunca las incluye) y permite probar el algoritmo con
 * vectores fijos, sin red.
 */

const ALGORITHM = 'AWS4-HMAC-SHA256';
const REGION = 'auto';
const SERVICE = 's3';
const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';
const MAX_EXPIRES_SECONDS = 900;

export interface R2PresignInput {
  /** `https://<account>.r2.cloudflarestorage.com` (sin `/` final). */
  endpoint: string;
  bucket: string;
  objectKey: string;
  accessKeyId: string;
  secretAccessKey: string;
  expiresInSeconds: number;
  /** Cabeceras que el cliente debe enviar y que se firman (p. ej. content-type). */
  headers?: Record<string, string>;
  method?: 'PUT';
  /** Inyectable para pruebas deterministas. */
  now?: Date;
}

export interface R2PresignedRequest {
  url: string;
  headers: Record<string, string>;
  expiresAt: Date;
}

/** RFC 3986: encodeURIComponent deja `!*'()` sin escapar y SigV4 no las acepta. */
export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Path-style: `/<bucket>/<key con cada segmento codificado>`. */
export function buildCanonicalUri(bucket: string, objectKey: string): string {
  const segments = objectKey
    .split('/')
    .filter((segment) => segment.length > 0)
    .map(encodeRfc3986);

  return `/${encodeRfc3986(bucket)}/${segments.join('/')}`;
}

/**
 * Valida el endpoint y devuelve su host.
 *
 * El path canónico lo construye esta función (`/<bucket>/<key>`), así que un
 * endpoint con ruta, query o fragmento firmaría una URL que no corresponde al
 * host real. Se rechaza aquí y en el esquema de entorno (falla al arrancar).
 */
function endpointHost(endpoint: string): string {
  let url: URL;

  try {
    url = new URL(endpoint);
  } catch {
    throw new Error('El endpoint del almacenamiento debe ser una URL válida.');
  }

  if (url.protocol !== 'https:') {
    throw new Error('El endpoint del almacenamiento debe ser https.');
  }

  if (url.search || url.hash) {
    throw new Error(
      'El endpoint del almacenamiento no puede incluir query ni fragmento.',
    );
  }

  if (url.pathname !== '' && url.pathname !== '/') {
    throw new Error(
      'El endpoint del almacenamiento no puede incluir una ruta.',
    );
  }

  return url.host;
}

export function presignR2Request(input: R2PresignInput): R2PresignedRequest {
  const ttl = Math.trunc(input.expiresInSeconds);
  if (!Number.isFinite(ttl) || ttl < 1 || ttl > MAX_EXPIRES_SECONDS) {
    throw new Error(
      `expiresInSeconds debe estar entre 1 y ${MAX_EXPIRES_SECONDS}.`,
    );
  }

  const endpoint = input.endpoint.replace(/\/+$/, '');
  const host = endpointHost(endpoint);

  const now = input.now ?? new Date();
  const amzDate = toAmzDate(now);
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/${REGION}/${SERVICE}/aws4_request`;
  const path = buildCanonicalUri(input.bucket, input.objectKey);

  // `host` siempre se firma: es la cabecera que SigV4 espera en una URL
  // prefirmada. Las demás (content-type) las reenvía el cliente.
  const signedHeaderValues = normalizeHeaders({
    host,
    ...(input.headers ?? {}),
  });
  const signedHeaderNames = Object.keys(signedHeaderValues).sort(
    compareCodeUnits,
  );
  const canonicalHeaders = signedHeaderNames
    .map((name) => `${name}:${signedHeaderValues[name]}\n`)
    .join('');
  const signedHeaders = signedHeaderNames.join(';');

  const query = [
    ['X-Amz-Algorithm', ALGORITHM],
    ['X-Amz-Credential', `${input.accessKeyId}/${scope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(ttl)],
    ['X-Amz-SignedHeaders', signedHeaders],
  ]
    .map(([key, value]) => `${encodeRfc3986(key)}=${encodeRfc3986(value)}`)
    .sort(compareCodeUnits)
    .join('&');

  const canonicalRequest = [
    'PUT',
    path,
    query,
    canonicalHeaders,
    signedHeaders,
    UNSIGNED_PAYLOAD,
  ].join('\n');

  const stringToSign = [
    ALGORITHM,
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signature = hmacHex(
    signingKey(input.secretAccessKey, dateStamp),
    stringToSign,
  );

  return {
    url: `${endpoint}${path}?${query}&X-Amz-Signature=${signature}`,
    // Sólo las cabeceras que el cliente debe reenviar: `host` lo pone el
    // cliente HTTP, exponerlo en el body no aporta nada.
    headers: Object.fromEntries(
      signedHeaderNames
        .filter((name) => name !== 'host')
        .map((name) => [
          canonicalHeaderName(name),
          signedHeaderValues[name],
        ]),
    ),
    expiresAt: new Date(now.getTime() + ttl * 1000),
  };
}

function normalizeHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> {
  const normalized: Record<string, string> = {};

  for (const [name, value] of Object.entries(headers ?? {})) {
    const header = name.trim().toLowerCase();
    if (!header) continue;
    normalized[header] = value.trim().replace(/\s+/g, ' ');
  }

  return normalized;
}

/** `content-type` → `Content-Type` para devolverlo al cliente. */
function canonicalHeaderName(name: string): string {
  return name
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('-');
}

function toAmzDate(date: Date): string {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Comparación por unidad de código: SigV4 exige cabeceras y parámetros
 * canónicos en orden lexicográfico de bytes, independiente del locale del
 * proceso (mismo orden que `Array.prototype.sort()` sin comparador).
 */
function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac('sha256', key).update(value, 'utf8').digest();
}

function hmacHex(key: Buffer, value: string): string {
  return createHmac('sha256', key).update(value, 'utf8').digest('hex');
}

function signingKey(secretAccessKey: string, dateStamp: string): Buffer {
  const dateKey = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const regionKey = hmac(dateKey, REGION);
  const serviceKey = hmac(regionKey, SERVICE);
  return hmac(serviceKey, 'aws4_request');
}
