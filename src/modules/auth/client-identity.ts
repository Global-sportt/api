import { AppError } from '@/common/errors/app-error';
import { hasBrowserEvidence } from '@/common/http/request-origin';
import type { ClientType } from '@/common/types/client';

/**
 * Decide a qué cliente pertenece una petición de autenticación usando solo lo
 * que el servidor puede observar:
 *
 * - `Sec-Fetch-*` presente ⇒ es un navegador (portal). Un navegador no puede
 *   pedir la audiencia móvil: si lo hiciera, el portal acuñaría tokens de la
 *   app con su propia sesión.
 * - refresh token en el body ⇒ transporte de la app (el portal usa la cookie
 *   httpOnly). El campo `client` del body no decide nada: la audiencia sale del
 *   transporte, que es lo que el servidor ve.
 *
 * Ninguna de las dos funciones exige cabeceras de navegador para identificar a
 * un cliente autenticado: la app prueba quién es con su token, no con headers.
 */

export type RequestHeaders = Record<string, unknown> | undefined;

export function resolveLoginClient(
  headers: RequestHeaders,
  declared?: ClientType,
): ClientType {
  if (declared === 'mobile' && hasBrowserEvidence(headers)) {
    throw new AppError(
      400,
      'CLIENT_NOT_ALLOWED',
      'La app móvil no puede autenticarse desde un navegador.',
    );
  }

  return declared ?? 'web';
}

/**
 * La app envía el refresh token en el body; el portal en la cookie httpOnly.
 * Un `client` declarado junto al token se ignora para no dejar la audiencia en
 * manos del llamante, pero se acepta en el contrato para no romper clientes.
 */
export function resolveRefreshClient(refreshTokenInBody: boolean): ClientType {
  return refreshTokenInBody ? 'mobile' : 'web';
}
