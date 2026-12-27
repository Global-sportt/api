import { createHash, createHmac } from 'node:crypto';
import { request as httpsRequest } from 'node:https';

/**
 * Cliente S3 mínimo para la suite e2e de la foto de perfil.
 *
 * La API nunca habla con el proveedor: sólo firma. Para probar el contrato de
 * verdad hace falta un almacenamiento compatible S3 al que apuntar la URL
 * firmada, así que estos helpers hablan con una instancia aislada en loopback
 * (versitygw/MinIO con TLS autofirmado y credenciales efímeras). No hay ningún
 * cliente de R2 aquí y la configuración rechaza cualquier host que no sea
 * loopback: la suite jamás puede alcanzar Cloudflare.
 *
 * El único pedido firmado con cabeceras (`PUT ?policy`) existe para dejar el
 * bucket en lectura pública, que es como R2 publica el dominio de imágenes; el
 * resto usa la URL prefirmada por la API tal cual la recibe el cliente.
 */

export interface E2eS3Config {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Falta ${name} para la suite de almacenamiento.`);
  return value;
}

/** Configuración del almacenamiento aislado, o `null` si no se configuró. */
export function readE2eS3Config(): E2eS3Config | null {
  if (!process.env.E2E_S3_ENDPOINT?.trim()) return null;

  const config: E2eS3Config = {
    endpoint: requireEnv('E2E_S3_ENDPOINT').replace(/\/+$/, ''),
    bucket: requireEnv('E2E_S3_BUCKET'),
    accessKeyId: requireEnv('E2E_S3_ACCESS_KEY_ID'),
    secretAccessKey: requireEnv('E2E_S3_SECRET_ACCESS_KEY'),
  };

  const url = new URL(config.endpoint);
  if (url.protocol !== 'https:') {
    throw new Error('E2E_S3_ENDPOINT debe ser https.');
  }
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error(
      `E2E_S3_ENDPOINT debe apuntar a loopback, no a "${url.hostname}".`,
    );
  }

  return config;
}

/** Variables `R2_*` que la API lee para firmar; se aplican antes de compilar. */
export function applyE2eStorageEnv(config: E2eS3Config, maxImageBytes: number): void {
  process.env.R2_ACCOUNT_ID = 'e2e-loopback';
  process.env.R2_BUCKET = config.bucket;
  process.env.R2_ACCESS_KEY_ID = config.accessKeyId;
  process.env.R2_SECRET_ACCESS_KEY = config.secretAccessKey;
  process.env.R2_ENDPOINT = config.endpoint;
  process.env.R2_PUBLIC_BASE_URL = `${config.endpoint}/${config.bucket}`;
  process.env.R2_UPLOAD_URL_TTL_SECONDS = '120';
  process.env.R2_MAX_IMAGE_BYTES = String(maxImageBytes);
  process.env.R2_ALLOWED_CONTENT_TYPES = 'image/jpeg,image/png,image/webp';
}

/**
 * `rejectUnauthorized: false` sólo porque el certificado es autofirmado para
 * 127.0.0.1; en producción tanto R2 como su dominio público usan TLS válido.
 */
function send(
  url: string,
  init: {
    method: string;
    headers?: Record<string, string>;
    body?: Buffer | string;
  },
): Promise<{ status: number; headers: Record<string, string | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const body = init.body === undefined ? undefined : Buffer.from(init.body);
    const req = httpsRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: init.method,
        headers: {
          ...init.headers,
          ...(body ? { 'content-length': String(body.length) } : {}),
        },
        rejectUnauthorized: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers as Record<string, string | undefined>,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

/** PUT a la URL prefirmada, tal como lo haría el navegador del cliente. */
export function putPresigned(
  uploadUrl: string,
  body: Buffer,
  contentType: string,
): ReturnType<typeof send> {
  return send(uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': contentType },
    body,
  });
}

/** GET anónimo del dominio público del bucket (la "recarga" de la foto). */
export function getPublicObject(publicUrl: string): ReturnType<typeof send> {
  return send(publicUrl, { method: 'GET' });
}

/**
 * Deja el bucket en lectura pública, igual que el dominio público de R2. Usa
 * firma SigV4 en cabeceras porque el prefirmado de la API es sólo para PUT.
 */
export async function ensurePublicReadBucket(config: E2eS3Config): Promise<void> {
  const policy = JSON.stringify({
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'E2ePublicAvatarRead',
        Effect: 'Allow',
        Principal: '*',
        Action: ['s3:GetObject'],
        Resource: [`arn:aws:s3:::${config.bucket}/*`],
      },
    ],
  });

  const target = new URL(`${config.endpoint}/${config.bucket}`);
  const payloadHash = sha256(policy);
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/us-east-1/s3/aws4_request`;
  const query = 'policy=';
  const headers: Record<string, string> = {
    host: target.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  const signedHeaders = Object.keys(headers).sort().join(';');
  const canonicalHeaders = Object.keys(headers)
    .sort()
    .map((name) => `${name}:${headers[name]}\n`)
    .join('');
  const canonicalRequest = [
    'PUT',
    target.pathname,
    query,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    sha256(canonicalRequest),
  ].join('\n');
  const signature = createHmac(
    'sha256',
    signingKey(config.secretAccessKey, dateStamp),
  )
    .update(stringToSign)
    .digest('hex');

  const response = await send(`${config.endpoint}${target.pathname}?${query}`, {
    method: 'PUT',
    headers: {
      ...headers,
      authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    body: policy,
  });

  if (response.status !== 204 && response.status !== 200) {
    throw new Error(
      `No se pudo publicar el bucket e2e: ${response.status} ${response.body.toString()}`,
    );
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac('sha256', key).update(value, 'utf8').digest();
}

function signingKey(secretAccessKey: string, dateStamp: string): Buffer {
  return hmac(
    hmac(hmac(hmac(`AWS4${secretAccessKey}`, dateStamp), 'us-east-1'), 's3'),
    'aws4_request',
  );
}
