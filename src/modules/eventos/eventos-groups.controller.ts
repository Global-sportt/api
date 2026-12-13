import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { TenantGuard } from '@/common/guards/tenant.guard';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import {
  AssignGroupDto,
  CreateCompetitionGroupDto,
  ListGroupsQueryDto,
  UpdateCompetitionGroupDto,
} from './dto/competition-group.dto';
import { CompetitionGroupDto } from './dto/competition.dto';
import { EventCompetitionGroupsService } from './event-competition-groups.service';

/**
 * Grupos de una competencia de la sede.
 *
 * Mismo prefijo de ruta y guards que `EstablishmentEventosController`; el
 * servicio exige gestión de la sede (`eventos:manage` + `eventos.gestionar`)
 * y filtra siempre por `establishmentId`.
 */
@ApiTags('eventos', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/eventos')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentEventosGroupsController {
  constructor(private readonly competitionGroups: EventCompetitionGroupsService) {}

  @Get('competencias/:competitionId/grupos')
  @Authorize('eventos', 'read')
  @ApiOperation({ summary: 'Listar los grupos de la competencia' })
  @ApiOkResponse({ type: [CompetitionGroupDto] })
  listGroups(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Query() query: ListGroupsQueryDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<CompetitionGroupDto[]> {
    return this.competitionGroups.listGroups(user.userId, establishmentId, competitionId, query.phase);
  }

  @Post('competencias/:competitionId/grupos')
  @Authorize('eventos', 'manage')
  @ApiOperation({
    summary: 'Crear un grupo de competencia',
    description: 'El deporte se hereda de la competencia; `phase` separa la fase regular de una final.',
  })
  @ApiCreatedResponse({ type: CompetitionGroupDto })
  @ApiResponse({ status: 403, description: 'Sin permiso eventos:manage.' })
  @ApiResponse({ status: 409, description: 'Grupo repetido en la fase.' })
  createGroup(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Body() dto: CreateCompetitionGroupDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<CompetitionGroupDto> {
    return this.competitionGroups.createGroup(user.userId, establishmentId, competitionId, dto);
  }

  @Patch('competencias/:competitionId/grupos/:groupId')
  @Authorize('eventos', 'manage')
  @ApiOperation({ summary: 'Editar un grupo de competencia', description: 'Cambia el nombre o la fase del grupo; ambos son opcionales.' })
  @ApiOkResponse({ type: CompetitionGroupDto })
  @ApiResponse({ status: 400, description: 'Sin campos para actualizar.' })
  @ApiResponse({ status: 404, description: 'Grupo no encontrado.' })
  @ApiResponse({ status: 409, description: 'Nombre repetido en la fase.' })
  updateGroup(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body() dto: UpdateCompetitionGroupDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<CompetitionGroupDto> {
    return this.competitionGroups.updateGroup(user.userId, establishmentId, competitionId, groupId, dto);
  }

  @Delete('competencias/:competitionId/grupos/:groupId')
  @Authorize('eventos', 'manage')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Borrar un grupo vacío',
    description: 'Solo se borra si no tiene equipos, inscripciones ni partidos; si no, responde 409.',
  })
  @ApiNoContentResponse({ description: 'Grupo borrado.' })
  @ApiResponse({ status: 404, description: 'Grupo no encontrado.' })
  @ApiResponse({ status: 409, description: 'El grupo no está vacío.' })
  async deleteGroup(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<void> {
    await this.competitionGroups.deleteGroup(user.userId, establishmentId, competitionId, groupId);
  }

  @Patch('competencias/:competitionId/grupos/:groupId/asignaciones')
  @Authorize('eventos', 'manage')
  @ApiOperation({
    summary: 'Asignar equipos o jugadores a un grupo',
    description: 'Mueve los equipos (y su inscripción) o las inscripciones individuales indicadas al grupo.',
  })
  @ApiOkResponse({ type: CompetitionGroupDto })
  @ApiResponse({ status: 400, description: 'Asignación vacía.' })
  @ApiResponse({ status: 404, description: 'Grupo, equipo o inscripción no encontrados.' })
  assignGroup(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body() dto: AssignGroupDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<CompetitionGroupDto> {
    return this.competitionGroups.assignGroup(user.userId, establishmentId, competitionId, groupId, dto);
  }
}
