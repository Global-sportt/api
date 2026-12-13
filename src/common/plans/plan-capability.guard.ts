import {
  CanActivate,
  ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import { PrismaService } from '@/prisma/prisma.service';
import { CapabilityResolver } from './capability-resolver.service';
import {
  REQUIRES_CAPABILITY_METADATA_KEY,
} from './requires-capability.decorator';
import type { CapabilityCode } from './capabilities';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Segundo gate de una ruta de pago: además del permiso de grupo, exige la
 * capacidad del plan del establecimiento.
 *
 * Orden obligatorio: `TenantGuard`, `AuthorizationGuard`, `PlanCapabilityGuard`.
 * Cuando corre, el tenant ya existe y el usuario ya tiene el permiso; este
 * guard solo decide si el plan contratado incluye la capacidad declarada con
 * `@RequiresCapability`. Responde 403 `CAPABILITY_DENIED` antes del
 * controlador y nunca compara nombres de plan.
 *
 * Sin capacidad declarada es un no-op, así que puede montarse en un controlador
 * entero y decorar solo las rutas pagas. No hay bypass para el Maestro: si una
 * ruta de tenant declara la capacidad, el establecimiento tiene que tenerla,
 * sin importar quién la invoque.
 */
@Injectable()
export class PlanCapabilityGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly capabilities: CapabilityResolver,
    private readonly logger: AppLogger,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<CapabilityCode>(
      REQUIRES_CAPABILITY_METADATA_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!required) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const principal = request.principal;

    if (!principal) {
      throw new AppError(
        401,
        'UNAUTHENTICATED',
        'Se requiere autenticación para acceder a este recurso.',
      );
    }

    const establishmentId = await this.resolveEstablishmentId(request);

    // Fail-closed: una ruta paga sin establecimiento en el contexto no puede
    // resolver el plan, así que no se permite.
    if (!establishmentId || !UUID_PATTERN.test(establishmentId)) {
      this.logDenial(request, required, undefined);
      throw denial();
    }

    const resolved = await this.capabilities.resolve(establishmentId);

    if (!resolved.capabilities.includes(required)) {
      this.logDenial(request, required, establishmentId, resolved.plan.id);
      throw denial();
    }

    this.logAllow(request, required, establishmentId, resolved.plan.id);

    return true;
  }

  private logDenial(
    request: Request,
    capability: string,
    establishmentId: string | undefined,
    planId?: string,
  ): void {
    this.logger.raw.info(
      {
        event: 'plan.capability.decision',
        requestId: request.id,
        actorId: request.principal?.userId,
        establishmentId: establishmentId ?? null,
        planId: planId ?? null,
        capability,
        decision: 'deny',
      },
      'plan_capability_decision',
    );
  }

  private logAllow(
    request: Request,
    capability: string,
    establishmentId: string,
    planId: string,
  ): void {
    this.logger.raw.info(
      {
        event: 'plan.capability.decision',
        requestId: request.id,
        actorId: request.principal?.userId,
        establishmentId,
        planId,
        capability,
        decision: 'allow',
      },
      'plan_capability_decision',
    );
  }

  /**
   * Establecimiento del recurso.
   *
   * El path y la query mandan. Las rutas de cliente sin sede en el path
   * (`/me/bookings/:bookingId/call`) la resuelven desde el recurso: se lee la
   * sede del `bookingId` (o del `callId`/`newsId`) antes de evaluar el plan,
   * así la capacidad se comprueba antes del controlador y no dentro de él.
   */
  private async resolveEstablishmentId(
    request: Request,
  ): Promise<string | undefined> {
    const fromPath = readEstablishmentId(request);
    if (fromPath) return fromPath;

    const params = request.params as Record<string, unknown> | undefined;

    try {
      if (isUuid(params?.bookingId)) {
        const booking = await this.prisma.booking.findUnique({
          where: { id: params.bookingId },
          select: { establishmentId: true },
        });
        return booking?.establishmentId;
      }

      if (isUuid(params?.callId)) {
        const call = await this.prisma.call.findUnique({
          where: { id: params.callId },
          select: { establishmentId: true },
        });
        return call?.establishmentId;
      }

      if (isUuid(params?.newsId)) {
        const news = await this.prisma.news.findUnique({
          where: { id: params.newsId },
          select: { establishmentId: true },
        });
        return news?.establishmentId ?? undefined;
      }
    } catch {
      // Un id inexistente no debe romper el guard: sin sede no hay capacidad y
      // la petición se deniega como si el recurso no existiera.
      return undefined;
    }

    return undefined;
  }
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

function denial(): AppError {
  return new AppError(
    403,
    'CAPABILITY_DENIED',
    'El plan del establecimiento no incluye esta función.',
  );
}

/**
 * El establecimiento sale del path, igual que en `TenantGuard` y
 * `AuthorizationGuard`: `params.establishmentId` o `params.id`. Las rutas de
 * cliente que no llevan la sede en el path deben declarar la capacidad solo
 * cuando el establecimiento ya está en el contexto del recurso.
 */
function readEstablishmentId(request: Request): string | undefined {
  const params = request.params as Record<string, unknown> | undefined;
  const query = request.query as Record<string, unknown> | undefined;

  if (typeof params?.establishmentId === 'string' && params.establishmentId) {
    return params.establishmentId;
  }

  if (typeof params?.id === 'string' && params.id) {
    return params.id;
  }

  if (typeof query?.establishmentId === 'string' && query.establishmentId) {
    return query.establishmentId;
  }

  return undefined;
}
