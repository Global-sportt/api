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
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { TenantGuard } from '@/common/guards/tenant.guard';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { PlansService } from './plans.service';
import type { EstablishmentCapabilitiesResponse } from './plans.types';

/**
 * Contexto de autorización en una sede.
 *
 * Es la proyección que consumen la web y la app: `permissions` (claves del
 * grupo, con su alcance) y `capabilities` (claves del plan activo) viajan en
 * listas distintas y el cliente las evalúa por separado; nunca se suman.
 * `TenantGuard` responde 404 si la sede no existe y 403 si el solicitante no
 * tiene membresía activa; el permiso de lectura lo exige `AuthorizationGuard`.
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
    summary: 'Permisos del usuario y capacidades del plan en la sede',
    description:
      'Devuelve `permissions` (claves del grupo con su alcance) y, aparte, `capabilities` (claves del plan activo). Son listas distintas: un plan sin beneficios devuelve `capabilities: []` y los permisos del usuario no cambian. Las reservas y el resto de funciones no dependen de esta lista.',
  })
  @ApiOkResponse({
    description: 'Permisos del usuario y plan activo con sus capacidades.',
  })
  @ApiForbiddenResponse({ description: 'Sin membresía activa o sin permiso.' })
  @ApiNotFoundResponse({ description: 'La sede no existe.' })
  context(
    @Param('establishmentId') establishmentId: string,
    @CurrentUser() principal: AuthenticatedPrincipal,
  ): Promise<EstablishmentCapabilitiesResponse> {
    return this.plans.contextFor(establishmentId, principal.userId);
  }
}
