import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { TenantGuard } from '@/common/guards/tenant.guard';
import { PlansService } from './plans.service';
import type { EstablishmentCapabilitiesResponse } from './plans.types';

/**
 * Capacidades del plan activo en el contexto de una sede.
 *
 * Es la proyección que consumen la web y la app: `permissions` (del grupo) y
 * `capabilities` (del plan) viajan en listas distintas y el cliente las evalúa
 * por separado. `TenantGuard` responde 404 si la sede no existe y 403 si el
 * solicitante no tiene membresía activa; el permiso de lectura lo exige
 * `AuthorizationGuard`.
 */
@ApiTags('plans', 'Portal web', 'App móvil')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/capabilities')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentCapabilitiesController {
  constructor(private readonly plans: PlansService) {}

  @Get()
  @Authorize('establishment', 'read')
  @ApiOperation({
    summary: 'Capacidades del plan del establecimiento',
    description:
      'Lista aparte de los permisos del usuario. Un plan sin beneficios devuelve `capabilities: []`; las reservas y el resto de funciones no dependen de esta lista.',
  })
  @ApiOkResponse({ description: 'Plan activo y sus capacidades.' })
  @ApiForbiddenResponse({ description: 'Sin membresía activa o sin permiso.' })
  @ApiNotFoundResponse({ description: 'La sede no existe.' })
  capabilities(
    @Param('establishmentId') establishmentId: string,
  ): Promise<EstablishmentCapabilitiesResponse> {
    return this.plans.capabilitiesFor(establishmentId);
  }
}
