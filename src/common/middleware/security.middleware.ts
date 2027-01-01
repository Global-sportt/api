import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { AppConfigService } from '@/config/app-config.service';
import { sendProblem } from '@/common/http/problem-response';
import { safeEqual } from '@/common/utils/crypto.util';
import { CSRF_COOKIE, REFRESH_COOKIE } from '@/modules/auth/auth.constants';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Doble envío de CSRF para el portal: la cookie httpOnly de refresco solo viaja
 * con el header `X-CSRF-Token` que el front leyó de su cookie pareja.
 *
 * El `Origin` y los metadatos `Sec-Fetch-*` se validan antes, en
 * `BrowserRequestMiddleware`; aquí solo queda el token.
 */
@Injectable()
export class SecurityMiddleware implements NestMiddleware {
  private readonly csrfExemptPaths: Set<string>;

  constructor(private readonly config: AppConfigService) {
    const prefix = `/${config.env.API_PREFIX.replace(/^\/+|\/+$/g, '')}`;
    this.csrfExemptPaths = new Set([
      `${prefix}/auth/login`,
      `${prefix}/auth/register`,
      `${prefix}/auth/password/forgot`,
      `${prefix}/auth/password/reset`,
      `${prefix}/auth/verify-email`,
      // Igual que `auth/login`: son públicas y no dependen de la cookie de
      // sesión, así que una cookie vieja del navegador no debe frenarlas.
      `${prefix}/auth/whatsapp/code`,
      `${prefix}/auth/whatsapp/verify`,
    ]);
  }

  use(req: Request, res: Response, next: NextFunction): void {
    if (SAFE_METHODS.has(req.method)) {
      next();
      return;
    }

    const refreshCookie = req.cookies?.[REFRESH_COOKIE] as string | undefined;
    if (refreshCookie && !this.isCsrfExempt(req)) {
      const csrfCookie = req.cookies?.[CSRF_COOKIE] as string | undefined;
      const rawHeader = req.headers['x-csrf-token'];
      const csrfHeader = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;

      if (
        !csrfCookie ||
        !csrfHeader ||
        !safeEqual(csrfCookie, csrfHeader)
      ) {
        sendProblem(
          req,
          res,
          403,
          'CSRF_TOKEN_INVALID',
          'Falta el token CSRF o no coincide.',
        );
        return;
      }
    }

    next();
  }

  private isCsrfExempt(req: Request): boolean {
    const path = req.path.replace(/\/+$/, '') || '/';
    if (this.csrfExemptPaths.has(path)) return true;

    // Los clientes móviles/API envían el refresh token en el body, no en cookie.
    if (path.endsWith('/auth/refresh') || path.endsWith('/auth/logout')) {
      const body = req.body as Record<string, unknown> | undefined;
      return (
        typeof body?.refreshToken === 'string' ||
        typeof body?.refresh_token === 'string'
      );
    }

    return false;
  }
}
