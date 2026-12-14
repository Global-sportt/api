import { Injectable } from '@nestjs/common';
import { AppError } from '@/common/errors/app-error';
import { CapabilityResolver } from '@/common/plans/capability-resolver.service';
import type {
  AssertEventCapabilityInput,
  EventCapabilityPort,
} from './event-capability.port';

/**
 * Implementación real del puerto de capacidades del bloque de eventos.
 *
 * La capacidad `eventos.gestionar` se resuelve contra el plan **de la sede
 * concreta** (`establishments.plan_id` → `plan_benefits`), que es la autoridad
 * del bloque de planes. No hay fallback permisivo: si la sede no tiene la
 * capacidad, la petición se rechaza con 403 `CAPABILITY_DENIED` antes de tocar
 * la base de competencias.
 *
 * En competencias multisede el servicio llama este método por cada sede del
 * cuerpo, así que una sede Free no puede colarse por compartir competencia con
 * otra que sí pagó.
 */
@Injectable()
export class PlanEventCapabilityAdapter implements EventCapabilityPort {
  constructor(private readonly capabilities: CapabilityResolver) {}

  async assertCapability({
    establishmentId,
    capability,
  }: AssertEventCapabilityInput): Promise<void> {
    const resolved = await this.capabilities.resolve(establishmentId);

    if (!resolved.capabilities.includes(capability)) {
      throw new AppError(
        403,
        'CAPABILITY_DENIED',
        'El plan de la sede no incluye la gestión de eventos deportivos.',
      );
    }
  }
}
