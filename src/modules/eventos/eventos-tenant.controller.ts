import {
  Body,
  Controller,
  Get,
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
  CompetitionDto,
  CompetitionSummaryDto,
  CreateCompetitionDto,
  ListCompetitionsQueryDto,
  UpdateCompetitionDto,
} from './dto/competition.dto';
import { SportDto } from './dto/sport.dto';
import { StandingsDto, StandingsQueryDto } from './dto/standings.dto';
import { EventCompetitionsService } from './event-competitions.service';
import { EventSportsService } from './event-sports.service';
import { EventStandingsService } from './event-standings.service';

/**
 * Administración de eventos deportivos de una sede: catálogo de deportes,
 * competencias y tabla de posiciones.
 *
 * `TenantGuard` resuelve la sede y exige membresía activa (o platform-admin);
 * Cerbos decide la acción `eventos:*` contra el mismo id de la ruta y el
 * servicio repite la comprobación de gestión antes de ejecutar: permiso de
 * grupo `eventos:manage` (o platform) y capacidad `eventos.gestionar` del plan
 * de la sede, resueltas por `EventVenueAccessService`. Una competencia de otra
 * sede responde 404 y un actor sin gestión responde 403 `VENUE_FORBIDDEN` o
 * `CAPABILITY_DENIED`. El servicio filtra siempre por `establishmentId`.
 *
 * Grupos, inscripciones y calendario viven en controladores propios con el
 * mismo prefijo de ruta y los mismos guards.
 */
@ApiTags('eventos', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/eventos')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentEventosController {
  constructor(
    private readonly sports: EventSportsService,
    private readonly competitions: EventCompetitionsService,
    private readonly standings: EventStandingsService,
  ) {}

  @Get('deportes')
  @Authorize('eventos', 'read')
  @ApiOperation({ summary: 'Listar el catálogo de deportes' })
  @ApiOkResponse({ type: [SportDto], description: 'Deportes disponibles.' })
  @ApiResponse({ status: 403, description: 'Sin permiso eventos:read.' })
  listSports(): Promise<SportDto[]> {
    return this.sports.list();
  }

  @Post('competencias')
  @Authorize('eventos', 'create')
  @ApiOperation({ summary: 'Crear una competencia' })
  @ApiCreatedResponse({ type: CompetitionDto })
  @ApiResponse({ status: 400, description: 'Fechas o datos inválidos.' })
  @ApiResponse({ status: 403, description: 'Sin eventos:create, gestión de la sede o capacidad del plan.' })
  @ApiResponse({ status: 404, description: 'Deporte no encontrado.' })
  @ApiResponse({ status: 409, description: 'Nombre de competencia repetido.' })
  createCompetition(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Body() dto: CreateCompetitionDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<CompetitionDto> {
    return this.competitions.create(user.userId, establishmentId, dto);
  }

  @Get('competencias')
  @Authorize('eventos', 'read')
  @ApiOperation({ summary: 'Listar las competencias de la sede' })
  @ApiOkResponse({ type: [CompetitionDto] })
  @ApiResponse({ status: 403, description: 'Sin eventos:read, gestión de la sede o capacidad del plan.' })
  listCompetitions(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Query() query: ListCompetitionsQueryDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<CompetitionDto[]> {
    return this.competitions.list(user.userId, establishmentId, query);
  }

  @Get('competencias/:competitionId')
  @Authorize('eventos', 'read')
  @ApiOperation({
    summary: 'Detalle de una competencia',
    description: 'Incluye conteos de equipos, inscripciones y partidos.',
  })
  @ApiOkResponse({ type: CompetitionSummaryDto })
  @ApiResponse({ status: 404, description: 'Competencia no encontrada.' })
  getCompetition(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<CompetitionSummaryDto> {
    return this.competitions.get(user.userId, establishmentId, competitionId);
  }

  @Patch('competencias/:competitionId')
  @Authorize('eventos', 'manage')
  @ApiOperation({
    summary: 'Configurar una competencia',
    description:
      'Permite cambiar deporte, modalidad, costo, criterios de desempate, reglas, fases y fechas.',
  })
  @ApiOkResponse({ type: CompetitionDto })
  @ApiResponse({ status: 400, description: 'Fechas inválidas.' })
  @ApiResponse({ status: 403, description: 'Sin permiso eventos:manage.' })
  @ApiResponse({ status: 404, description: 'Competencia o deporte no encontrado.' })
  updateCompetition(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Body() dto: UpdateCompetitionDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<CompetitionDto> {
    return this.competitions.update(
      user.userId,
      establishmentId,
      competitionId,
      dto,
    );
  }

  @Get('competencias/:competitionId/tabla')
  @Authorize('eventos', 'read')
  @ApiOperation({
    summary: 'Tabla de posiciones en vivo',
    description:
      'Fútbol: puntos, GF, GC y tarjetas. Pádel/tenis: partidos, sets y games. Filtra por groupId o phase.',
  })
  @ApiOkResponse({ type: StandingsDto })
  @ApiResponse({ status: 400, description: 'Filtro ambiguo (groupId y phase).' })
  getStandings(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Query() query: StandingsQueryDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<StandingsDto> {
    return this.standings.get(user.userId, establishmentId, competitionId, query);
  }
}
