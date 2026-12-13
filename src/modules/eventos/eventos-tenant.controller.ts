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
  CompetitionDto,
  CompetitionGroupDto,
  CompetitionSummaryDto,
  CreateCompetitionDto,
  ListCompetitionsQueryDto,
  UpdateCompetitionDto,
} from './dto/competition.dto';
import {
  AssignGroupDto,
  CreateCompetitionGroupDto,
  ListGroupsQueryDto,
  UpdateCompetitionGroupDto,
} from './dto/competition-group.dto';
import {
  CreateMatchDto,
  ListMatchesQueryDto,
  MatchDto,
  RegisterMatchResultDto,
} from './dto/match.dto';
import {
  ListRegistrationsQueryDto,
  RegisterRegistrationPaymentDto,
  RegistrationDto,
  RegistrationPaymentResponseDto,
  RegistrationWithCompetitorDto,
  UpdateRegistrationStatusDto,
} from './dto/registration.dto';
import { SportDto } from './dto/sport.dto';
import { StandingsDto, StandingsQueryDto } from './dto/standings.dto';
import {
  CreateScheduleBlockDto,
  ListCalendarQueryDto,
  ScheduleBlockDto,
  UpdateScheduleBlockDto,
} from './dto/schedule.dto';
import { EventCompetitionGroupsService } from './event-competition-groups.service';
import { EventCompetitionsService } from './event-competitions.service';
import { EventMatchesService } from './event-matches.service';
import { EventRegistrationsService } from './event-registrations.service';
import { EventScheduleService } from './event-schedule.service';
import { EventSportsService } from './event-sports.service';
import { EventStandingsService } from './event-standings.service';

/**
 * Administración de eventos deportivos de una sede.
 *
 * `TenantGuard` resuelve la sede y exige membresía activa (o platform-admin);
 * Cerbos decide la acción `eventos:*` contra el mismo id de la ruta y el
 * servicio repite la comprobación de gestión antes de ejecutar: permiso de
 * grupo `eventos:manage` (o platform) y capacidad `eventos.gestionar` del plan
 * de la sede, resueltas por `EventVenueAccessService`. Una competencia de otra
 * sede responde 404 y un actor sin gestión responde 403 `VENUE_FORBIDDEN` o
 * `CAPABILITY_DENIED`. El servicio filtra siempre por `establishmentId`.
 */
@ApiTags('eventos', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/eventos')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentEventosController {
  constructor(
    private readonly sports: EventSportsService,
    private readonly competitions: EventCompetitionsService,
    private readonly competitionGroups: EventCompetitionGroupsService,
    private readonly registrations: EventRegistrationsService,
    private readonly matches: EventMatchesService,
    private readonly schedule: EventScheduleService,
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

  @Get('calendario')
  @Authorize('eventos', 'read')
  @ApiOperation({
    summary: 'Calendario de la sede',
    description: 'Bloques que se juegan en la sede, con filtro opcional por rango y cancha.',
  })
  @ApiOkResponse({ type: [ScheduleBlockDto] })
  @ApiResponse({ status: 400, description: 'Rango de fechas inválido.' })
  listEstablishmentCalendar(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Query() query: ListCalendarQueryDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<ScheduleBlockDto[]> {
    return this.schedule.listForEstablishment(user.userId, establishmentId, query);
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

  @Get('competencias/:competitionId/inscripciones')
  @Authorize('eventos', 'read')
  @ApiOperation({ summary: 'Listar las inscripciones de la competencia' })
  @ApiOkResponse({ type: [RegistrationWithCompetitorDto] })
  listRegistrations(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Query() query: ListRegistrationsQueryDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<RegistrationWithCompetitorDto[]> {
    return this.registrations.list(user.userId, establishmentId, competitionId, query);
  }

  @Patch('competencias/:competitionId/inscripciones/:registrationId/estado')
  @Authorize('eventos', 'manage')
  @ApiOperation({
    summary: 'Cambiar el estado de una inscripción',
    description: 'Confirmar una inscripción con costo exige un pago registrado (409 PAYMENT_REQUIRED).',
  })
  @ApiOkResponse({ type: RegistrationDto })
  @ApiResponse({ status: 403, description: 'Sin permiso eventos:manage.' })
  @ApiResponse({ status: 409, description: 'Transición no permitida.' })
  updateRegistrationStatus(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Param('registrationId', new ParseUUIDPipe()) registrationId: string,
    @Body() dto: UpdateRegistrationStatusDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<RegistrationDto> {
    return this.registrations.updateStatus(user.userId, establishmentId, competitionId, registrationId, dto.status);
  }

  @Post('competencias/:competitionId/inscripciones/:registrationId/pago')
  @Authorize('eventos', 'manage')
  @ApiOperation({
    summary: 'Registrar el pago de una inscripción en efectivo o transferencia',
    description: 'El pago manual confirma la inscripción. `card` se rechaza aquí: usa el endpoint de DaviPay.',
  })
  @ApiCreatedResponse({ type: RegistrationPaymentResponseDto })
  @ApiResponse({ status: 400, description: 'Método de pago inválido.' })
  @ApiResponse({ status: 409, description: 'Inscripción cerrada, gratuita o ya pagada.' })
  payRegistration(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Param('registrationId', new ParseUUIDPipe()) registrationId: string,
    @Body() dto: RegisterRegistrationPaymentDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<RegistrationPaymentResponseDto> {
    return this.registrations.payManual(user.userId, establishmentId, competitionId, registrationId, dto);
  }

  @Get('competencias/:competitionId/partidos')
  @Authorize('eventos', 'read')
  @ApiOperation({ summary: 'Listar los partidos de la competencia' })
  @ApiOkResponse({ type: [MatchDto] })
  listMatches(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Query() query: ListMatchesQueryDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<MatchDto[]> {
    return this.matches.list(user.userId, establishmentId, competitionId, query);
  }

  @Post('competencias/:competitionId/partidos')
  @Authorize('eventos', 'manage')
  @ApiOperation({
    summary: 'Programar un partido',
    description: 'Solo entre inscripciones confirmadas de la misma competencia y modalidad.',
  })
  @ApiCreatedResponse({ type: MatchDto })
  @ApiResponse({ status: 400, description: 'Inscripciones iguales.' })
  @ApiResponse({ status: 409, description: 'Inscripción sin confirmar o modalidad distinta.' })
  createMatch(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Body() dto: CreateMatchDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<MatchDto> {
    return this.matches.create(user.userId, establishmentId, competitionId, dto);
  }

  @Get('competencias/:competitionId/calendario')
  @Authorize('eventos', 'read')
  @ApiOperation({
    summary: 'Calendario de la competencia',
    description: 'Bloques de todas las sedes participantes, con filtro opcional por rango y cancha.',
  })
  @ApiOkResponse({ type: [ScheduleBlockDto] })
  @ApiResponse({ status: 400, description: 'Rango de fechas inválido.' })
  @ApiResponse({ status: 404, description: 'Competencia no encontrada.' })
  listCalendar(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Query() query: ListCalendarQueryDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<ScheduleBlockDto[]> {
    return this.schedule.listForCompetition(user.userId, establishmentId, competitionId, query);
  }

  @Post('competencias/:competitionId/partidos/:matchId/bloque')
  @Authorize('eventos', 'manage')
  @ApiOperation({
    summary: 'Programar el bloque de un partido',
    description:
      'Reserva la cancha de la sede indicada en la misma transacción que crea el bloque. El no-cruce lo impone la restricción GiST de `bookings`: si la franja está ocupada responde 409 SCHEDULE_CONFLICT con el detalle del conflicto. La sede debe participar en la competencia y el actor debe gestionarla.',
  })
  @ApiCreatedResponse({ type: ScheduleBlockDto })
  @ApiResponse({ status: 400, description: 'Rango o ventana del bloque inválido.' })
  @ApiResponse({
    status: 403,
    description: 'No gestiona la sede del bloque o le falta eventos.gestionar.',
  })
  @ApiResponse({
    status: 409,
    description:
      'SCHEDULE_CONFLICT, MATCH_ALREADY_SCHEDULED, SPACE_INACTIVE o partido cancelado.',
  })
  createBlock(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Param('matchId', new ParseUUIDPipe()) matchId: string,
    @Body() dto: CreateScheduleBlockDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<ScheduleBlockDto> {
    return this.schedule.create(
      user.userId,
      establishmentId,
      competitionId,
      matchId,
      dto,
    );
  }

  @Patch('competencias/:competitionId/calendario/:blockId')
  @Authorize('eventos', 'manage')
  @ApiOperation({
    summary: 'Reprogramar un bloque',
    description:
      'Mueve la reserva y el bloque juntos; valida la ventana de la competencia y el solapamiento en la cancha destino.',
  })
  @ApiOkResponse({ type: ScheduleBlockDto })
  @ApiResponse({ status: 400, description: 'Sin campos o rango inválido.' })
  @ApiResponse({ status: 409, description: 'La nueva franja se cruza con otra reserva.' })
  updateBlock(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Param('blockId', new ParseUUIDPipe()) blockId: string,
    @Body() dto: UpdateScheduleBlockDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<ScheduleBlockDto> {
    return this.schedule.update(
      user.userId,
      establishmentId,
      competitionId,
      blockId,
      dto,
    );
  }

  @Delete('competencias/:competitionId/calendario/:blockId')
  @Authorize('eventos', 'manage')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Liberar el bloque de un partido',
    description: 'Borra el bloque y la reserva que ocupa la cancha.',
  })
  @ApiNoContentResponse({ description: 'Bloque y reserva borrados.' })
  @ApiResponse({ status: 404, description: 'Bloque no encontrado.' })
  async deleteBlock(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Param('blockId', new ParseUUIDPipe()) blockId: string,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<void> {
    await this.schedule.remove(
      user.userId,
      establishmentId,
      competitionId,
      blockId,
    );
  }

  @Post('competencias/:competitionId/partidos/:matchId/resultado')
  @Authorize('eventos', 'manage')
  @ApiOperation({
    summary: 'Registrar o corregir el resultado de un partido',
    description:
      'Fútbol: goles y tarjetas. Pádel/tenis: sets y games. Repetir la llamada actualiza el resultado.',
  })
  @ApiCreatedResponse({ type: MatchDto })
  @ApiResponse({ status: 400, description: 'Marcador incompatible con el deporte.' })
  @ApiResponse({ status: 409, description: 'Partido cancelado.' })
  registerResult(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Param('matchId', new ParseUUIDPipe()) matchId: string,
    @Body() dto: RegisterMatchResultDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<MatchDto> {
    return this.matches.registerResult(
      establishmentId,
      competitionId,
      matchId,
      user.userId,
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
