import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CreatePlanDto } from './dto/create-plan.dto';
import { PlansService } from './plans.service';
import type { PlanResponse } from './plans.types';

/**
 * Catálogo de planes del Maestro.
 *
 * El permiso es `plan:manage` (solo plataforma). El controlador no compara el
 * nombre del rol ni el nombre del plan: crear un plan es configurar el
 * catálogo, y el plan se enciende por sus beneficios.
 */
@ApiTags('plans', 'Portal web')
@ApiBearerAuth()
@Controller('admin/plans')
@Authorize('plan', 'manage')
@UseGuards(AuthorizationGuard)
export class PlansController {
  constructor(private readonly plans: PlansService) {}

  @Get()
  @ApiOperation({
    summary: 'Listar los planes y sus beneficios',
    description:
      'Devuelve el catálogo ordenado por identificador. Cada beneficio trae la capacidad que enciende y el texto visible.',
  })
  @ApiOkResponse({ description: 'Planes con sus beneficios.' })
  @ApiForbiddenResponse({ description: 'Sin permiso plan:manage.' })
  list(): Promise<PlanResponse[]> {
    return this.plans.list();
  }

  @Post()
  @ApiOperation({
    summary: 'Crear un plan con sus beneficios',
    description:
      'Solo el Maestro. El cuerpo exige el nombre y al menos un beneficio con su texto y su capacidad. El identificador estable se deriva del nombre; dos beneficios con la misma capacidad responden 400.',
  })
  @ApiCreatedResponse({ description: 'Plan creado con sus beneficios.' })
  @ApiBadRequestResponse({
    description:
      'Nombre inválido, sin beneficios, capacidad desconocida o capacidad duplicada.',
  })
  @ApiForbiddenResponse({ description: 'Sin permiso plan:manage.' })
  @ApiConflictResponse({
    description: 'Ya existe un plan con ese nombre o identificador.',
  })
  create(@Body() dto: CreatePlanDto): Promise<PlanResponse> {
    return this.plans.create(dto);
  }
}
