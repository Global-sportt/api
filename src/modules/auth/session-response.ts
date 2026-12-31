import type { Request, Response } from 'express';
import type { ClientType } from './auth.constants';
import type { AuthCookiesService } from './services/auth-cookies.service';
import type { IssuedSession } from './services/session.service';
import { AuthResponseDto, UserResponseDto } from './dto/auth-response.dto';

export interface SessionResponseInput {
  req: Request;
  res: Response;
  cookies: AuthCookiesService;
  session: IssuedSession;
  client: ClientType;
  csrfToken?: string;
}

/**
 * Respuesta de sesión compartida por `auth/login`, `auth/whatsapp/verify` y
 * `auth/refresh`: cookies httpOnly + token CSRF para la web y refresh token en
 * el cuerpo para los clientes móviles.
 */
export function respondWithSession({
  req,
  res,
  cookies,
  session,
  client,
  csrfToken,
}: SessionResponseInput): AuthResponseDto {
  const common = {
    accessToken: session.accessToken,
    tokenType: 'Bearer' as const,
    expiresIn: session.accessTokenExpiresIn,
    accessTokenExpiresAt: session.accessTokenExpiresAt,
    user: UserResponseDto.from(session.user),
  };

  if (client === 'web') {
    const csrf = csrfToken ?? cookies.issueCsrfToken(req);
    cookies.setSessionCookies(res, {
      refreshToken: session.refreshToken,
      refreshExpiresAt: session.refreshTokenExpiresAt,
      csrfToken: csrf,
    });
    return { ...common, csrfToken: csrf };
  }

  return {
    ...common,
    refreshToken: session.refreshToken,
    refreshExpiresAt: session.refreshTokenExpiresAt.toISOString(),
  };
}
