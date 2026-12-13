import { Inject, Injectable } from '@nestjs/common';
import { MembershipStatus, PermissionScope } from '@prisma/client';
import { PermissionResolver } from '@/common/authz/permission-resolver.service';
import { AppError } from '@/common/errors/app-error';
import {
  EVENT_CAPABILITY_PORT,
  EVENT_GESTIONAR_CAPABILITY,
  type EventCapabilityPort,
} from './event-capability.port';
import { EVENTOS_MANAGE_PERMISSION } from './event-venue-scope';

/**
 * Comprobación de gestión de una sede del bloque de eventos.
 *
 * Cerbos decide la acción `eventos:manage` de la sede de la ruta. Cuando una
 * competencia es multisede, las demás sedes llegan en el cuerpo de la petición
 * y el guard no las ve: este servicio resuelve los permisos efectivos del actor
 * en cada una y exige membresía `active` con `eventos:manage` de alcance
 * `establishment` o `platform`. Después comprueba la capacidad del plan a
 * través del puerto (`eventos.gestionar`), que es lo único que aporta Planes.
 *
 * Un actor sin gestión recibe 403 `VENUE_FORBIDDEN`, nunca 404: la sede existe
 * y el llamador ya la nombró.
 */
@Injectable()
export class EventVenueAccessService {
  constructor(
    private readonly permissions: PermissionResolver,
    @Inject(EVENT_CAPABILITY_PORT)
    private readonly capabilities: EventCapabilityPort,
  ) {}

  async assertManages(actorId: string, establishmentId: string): Promise<void> {
    const resolved = await this.permissions.resolve(actorId, establishmentId);

    if (!resolved.isPlatformAdmin) {
      const scope = resolved.permissions[EVENTOS_MANAGE_PERMISSION];
      const manages =
        resolved.membershipStatus === MembershipStatus.active &&
        scope !== undefined &&
        scope !== PermissionScope.own;

      if (!manages) {
        throw new AppError(
          403,
          'VENUE_FORBIDDEN',
          'No gestionas los eventos de una de las sedes solicitadas.',
        );
      }
    }

    await this.assertCapability(actorId, establishmentId);
  }

  /**
   * Solo la capacidad del plan, sin permisos de grupo. La usa la sede de la
   * ruta, donde Cerbos ya decidió `eventos:create`/`eventos:manage`.
   */
  async assertCapability(
    actorId: string,
    establishmentId: string,
  ): Promise<void> {
    await this.capabilities.assertCapability({
      actorId,
      establishmentId,
      capability: EVENT_GESTIONAR_CAPABILITY,
    });
  }

  /** true cuando el actor gestiona la sede; usado para decidir borrados. */
  async manages(actorId: string, establishmentId: string): Promise<boolean> {
    try {
      await this.assertManages(actorId, establishmentId);
      return true;
    } catch {
      return false;
    }
  }
}
