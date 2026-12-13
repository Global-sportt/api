import { readHeaderValue } from './request-origin';

/**
 * Lectura de la audiencia de un access token **sin verificarlo**. La usa la
 * puerta del portal para decidir si la petición pertenece a una sesión web y
 * debe aportar evidencia de navegador (`Origin` o `Sec-Fetch-*`).
 *
 * No sustituye a la verificación: el `JwtAuthGuard` sigue validando firma,
 * emisor y audiencia. Aquí solo se decodifica el cuerpo para clasificar el
 * transporte; un token manipulado que se declare móvil no gana nada, porque su
 * firma se rechaza después con `401`.
 */

export interface AccessTokenClaims {
  aud?: string | string[];
  cli?: string;
}

export function readBearerToken(
  headers: Record<string, unknown> | undefined,
): string | undefined {
  const authorization = readHeaderValue(headers, 'authorization');
  if (!authorization) return undefined;

  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  return match ? match[1].trim() : undefined;
}

export function decodeJwtClaims(token: string): AccessTokenClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload: unknown = JSON.parse(json);
    if (typeof payload !== 'object' || payload === null) return null;
    return payload as AccessTokenClaims;
  } catch {
    return null;
  }
}

function audiencesOf(claims: AccessTokenClaims): string[] {
  if (Array.isArray(claims.aud)) return claims.aud;
  return claims.aud ? [claims.aud] : [];
}

/**
 * `true` cuando el token se emitió para la audiencia del portal. El `cli`
 * explícito manda: un token móvil nunca cuenta como sesión web aunque su
 * audiencia declarada estuviera manipulada.
 */
export function isPortalAudienceToken(
  token: string | undefined,
  portalAudience: string,
): boolean {
  if (!token) return false;

  const claims = decodeJwtClaims(token);
  if (!claims) return false;
  if (claims.cli === 'mobile') return false;

  return audiencesOf(claims).includes(portalAudience);
}
