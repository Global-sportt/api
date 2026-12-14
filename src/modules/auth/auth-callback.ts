import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import { OAuthCallbackError, OAuthService } from './services/oauth.service';

/** Primer valor de un parámetro de query que puede venir repetido. */
export function firstQueryValue(
  value: string | string[] | undefined,
): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * Destino del 302 cuando el callback de Google falla.
 *
 * El flujo siempre vuelve a la web: el `state` ya validado decide el destino y
 * un error inesperado se registra, nunca se propaga al navegador.
 */
export function oauthFailureRedirect(
  error: unknown,
  oauth: OAuthService,
  logger: AppLogger,
  requestId: string,
): string {
  if (error instanceof OAuthCallbackError) {
    return error.redirectUrl;
  }

  if (error instanceof AppError && error.code === 'OAUTH_NOT_CONFIGURED') {
    return oauth.redirectToError('oauth_not_configured');
  }

  logger.raw.warn(
    {
      event: 'oauth_callback_unhandled',
      requestId,
      err: error,
    },
    'oauth_callback_unhandled',
  );
  return oauth.redirectToError('oauth_failed');
}
