import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { AppConfigService } from '@/config/app-config.service';
import { evaluateBrowserRequest } from '@/common/http/browser-request.rules';
import {
  isPortalAudienceToken,
  readBearerToken,
} from '@/common/http/jwt-audience';
import { sendProblem } from '@/common/http/problem-response';
import {
  normalizeOrigin,
  readHeaderValue,
} from '@/common/http/request-origin';
import { REFRESH_COOKIE } from '@/modules/auth/auth.constants';

/**
 * Puerta defensiva del portal que corre antes de los controladores.
 *
 * Valida el `Origin` exacto del front y, cuando el navegador los envía, los
 * metadatos `Sec-Fetch-Site|Mode|Dest`. Los clientes móviles, los webhooks
 * firmados y el callback OAuth no se ven obligados a enviar cabeceras de
 * navegador: su identidad la prueban el token (audiencia propia) o la firma.
 */
@Injectable()
export class BrowserRequestMiddleware implements NestMiddleware {
  private readonly allowedOrigins: ReadonlySet<string>;
  private readonly portalAudience: string;
  private readonly webhookPrefix: string;
  private readonly exemptPaths: ReadonlySet<string>;

  constructor(private readonly config: AppConfigService) {
    // `corsOrigins` ya devuelve orígenes exactos y normalizados. El origen
    // público de la propia API se añade para que Swagger UI (servido desde
    // `API_PUBLIC_URL`) no reciba 403 al probar endpoints desde el mismo host.
    const apiOrigin = normalizeOrigin(config.env.API_PUBLIC_URL);
    this.allowedOrigins = new Set(
      apiOrigin ? [...config.corsOrigins, apiOrigin] : config.corsOrigins,
    );
    this.portalAudience = config.jwtAudience;

    const prefix = `/${config.env.API_PREFIX.replace(/^\/+|\/+$/g, '')}`;
    this.webhookPrefix = `${prefix}/webhooks/`;
    this.exemptPaths = new Set([`${prefix}/auth/oauth/google/callback`]);
  }

  use(req: Request, res: Response, next: NextFunction): void {
    const path = this.pathOf(req);

    const verdict = evaluateBrowserRequest({
      method: req.method,
      origin: readHeaderValue(req.headers, 'origin'),
      headers: req.headers,
      allowedOrigins: this.allowedOrigins,
      hasSessionCookie: Boolean(req.cookies?.[REFRESH_COOKIE]),
      portalAudience: isPortalAudienceToken(
        readBearerToken(req.headers),
        this.portalAudience,
      ),
      exempt: this.isExempt(path),
    });

    if (verdict.allow) {
      next();
      return;
    }

    sendProblem(req, res, verdict.status, verdict.code, verdict.message);
  }

  private pathOf(req: Request): string {
    const raw = req.path ?? req.url ?? '/';
    return raw.replace(/\/+$/, '') || '/';
  }

  private isExempt(path: string): boolean {
    return (
      path.startsWith(this.webhookPrefix) || this.exemptPaths.has(path)
    );
  }
}
