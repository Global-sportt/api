import { Inject, Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { AppError } from '@/common/errors/app-error';
import {
  AUTHZ_PERMISSION_RESOLVER,
  type PermissionResolver,
} from '@/common/authz/authorization.types';

export const EVENTOS_PERMISSION_PREFIX = 'eventos:';
export const EVENTOS_ACCESS_DENIED_CODE = 'EVENTOS_FORBIDDEN';

/**
 * Puerta de grupo del módulo de eventos deportivos.
 *
 * Valida **solo** que el actor tenga algún permiso `eventos:*`. La acción
 * concreta (leer, inscribir, crear o gestionar) la sigue decidiendo Cerbos en
 * `AuthorizationGuard`, y la propiedad/visibilidad del objeto la comprueba el
 * servicio.
 *
 * TODO(planes): comprobar la capacidad del plan (`eventos.gestionar` y el
 * límite de eventos contratado) cuando el bloque de Planes exponga esa
 * consulta. Ese bloque está fuera de esta rama; hasta entonces el middleware
 * deja pasar a cualquier principal con permiso de grupo.
 */
@Injectable()
export class EventsAccessMiddleware implements NestMiddleware {
  constructor(
    @Inject(AUTHZ_PERMISSION_RESOLVER)
    private readonly permissions: PermissionResolver,
  ) {}

  async use(
    request: Request,
    _response: Response,
    next: NextFunction,
  ): Promise<void> {
    const principal = request.principal;

    // Sin principal, el guard de autenticación responde 401; el middleware no
    // adelanta ese veredicto.
    if (!principal) {
      next();
      return;
    }

    const resolved = await this.permissions.resolve(principal.userId);
    const hasGroupPermission = Object.keys(resolved.permissions).some((code) =>
      code.startsWith(EVENTOS_PERMISSION_PREFIX),
    );

    if (!hasGroupPermission) {
      throw new AppError(
        403,
        EVENTOS_ACCESS_DENIED_CODE,
        'No tienes acceso al módulo de eventos deportivos.',
      );
    }

    // TODO(planes): capacidad del plan antes de continuar.
    next();
  }
}
