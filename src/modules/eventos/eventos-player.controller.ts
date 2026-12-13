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
import type { AuthenticatedPrincipal } from '@/common/types/express';
import {
  CompetitionDto,
  PlayerCompetitionsQueryDto,
} from './dto/competition.dto';
import {
  CreateTeamDto,
  JoinRequestDto,
  JoinTeamResponseDto,
  ListJoinRequestsQueryDto,
  ResolveJoinRequestDto,
  TeamDto,
  TeamRegistrationResponseDto,
} from './dto/team.dto';
import {
  CreateIndividualRegistrationDto,
  ListRegistrationsQueryDto,
  MyRegistrationDto,
  RegistrationCardPaymentResponseDto,
  RegistrationDto,
} from './dto/registration.dto';
import {
  EventNotificationDto,
  ListEventNotificationsQueryDto,
} from './dto/notification.dto';
import { StandingsDto, StandingsQueryDto } from './dto/standings.dto';
import { EventCompetitionCatalogService } from './event-competition-catalog.service';
import { EventNotificationsService } from './event-notifications.service';
import { EventRegistrationsService } from './event-registrations.service';
import { EventRegistrationPaymentsService } from './event-registration-payments.service';
import { EventStandingsService } from './event-standings.service';
import { EventTeamsService } from './event-teams.service';

/**
 * Rutas del jugador. No llevan tenant en la ruta: Cerbos resuelve el alcance
 * `own` contra el `userId` del actor y el servicio comprueba propiedad y
 * visibilidad del equipo antes de mutar.
 */
@ApiTags('eventos', 'Portal web')
@ApiBearerAuth()
@Controller('eventos')
@UseGuards(AuthorizationGuard)
export class EventosPlayerController {
  constructor(
    private readonly catalog: EventCompetitionCatalogService,
    private readonly teams: EventTeamsService,
    private readonly registrations: EventRegistrationsService,
    private readonly payments: EventRegistrationPaymentsService,
    private readonly standings: EventStandingsService,
  ) {}

  @Get('competencias')
  @Authorize('eventos', 'read')
  @ApiOperation({
    summary: 'Listar competencias publicadas de una sede',
    description:
      'Solo competencias publicadas, en juego o terminadas. Incluye el estado de inscripción del usuario en sesión.',
  })
  @ApiOkResponse({ type: [CompetitionDto] })
  listCompetitions(
    @Query() query: PlayerCompetitionsQueryDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<CompetitionDto[]> {
    return this.catalog.listPublished(query, user.userId);
  }

  @Get('competencias/:competitionId')
  @Authorize('eventos', 'read')
  @ApiOperation({
    summary: 'Consultar una competencia publicada',
    description:
      'Incluye reglas, costo y el estado de inscripción del usuario en sesión (`myRegistrationStatus`).',
  })
  @ApiOkResponse({ type: CompetitionDto })
  @ApiResponse({ status: 404, description: 'Competencia no disponible.' })
  getCompetition(
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<CompetitionDto> {
    return this.catalog.getPublished(competitionId, user.userId);
  }

  @Get('competencias/:competitionId/tabla')
  @Authorize('eventos', 'read')
  @ApiOperation({
    summary: 'Tabla de posiciones publicada',
    description:
      'Fútbol: puntos, GF, GC y tarjetas. Pádel/tenis: puntos, sets y games. Misma tabla que la ruta de la sede, sin exigir membresía.',
  })
  @ApiOkResponse({ type: StandingsDto })
  @ApiResponse({ status: 400, description: 'Filtro ambiguo (groupId y phase).' })
  @ApiResponse({ status: 404, description: 'Competencia no disponible.' })
  getStandings(
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Query() query: StandingsQueryDto,
  ): Promise<StandingsDto> {
    return this.standings.getPublic(competitionId, query);
  }

  @Get('competencias/:competitionId/equipos')
  @Authorize('eventos', 'read')
  @ApiOperation({ summary: 'Listar los equipos de la competencia' })
  @ApiOkResponse({ type: [TeamDto] })
  listTeams(
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
  ): Promise<TeamDto[]> {
    return this.teams.listByCompetition(competitionId);
  }

  @Post('competencias/:competitionId/equipos')
  @Authorize('eventos', 'register')
  @ApiOperation({
    summary: 'Crear un equipo y quedar como líder',
    description:
      'El equipo se crea con su inscripción en la misma transacción; el costo queda a nombre del líder.',
  })
  @ApiCreatedResponse({
    type: TeamRegistrationResponseDto,
    description: 'Equipo e inscripción creados.',
  })
  @ApiResponse({ status: 409, description: 'Competencia cerrada, modalidad o nombre repetido.' })
  createTeam(
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Body() dto: CreateTeamDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<TeamRegistrationResponseDto> {
    return this.teams.create(user.userId, competitionId, dto);
  }

  @Post('competencias/:competitionId/inscripciones')
  @Authorize('eventos', 'register')
  @ApiOperation({
    summary: 'Inscribirse individualmente en una competencia',
    description:
      'Solo para modalidad individual (pádel/tenis). Con costo > 0 nace pendiente de pago.',
  })
  @ApiCreatedResponse({ type: RegistrationDto })
  @ApiResponse({ status: 409, description: 'Competencia cerrada, modalidad o inscripción duplicada.' })
  registerIndividual(
    @Param('competitionId', new ParseUUIDPipe()) competitionId: string,
    @Body() _dto: CreateIndividualRegistrationDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<RegistrationDto> {
    return this.registrations.createIndividual(user.userId, competitionId);
  }

  @Post('equipos/:teamId/ingreso')
  @Authorize('eventos', 'register')
  @ApiOperation({
    summary: 'Unirse a un equipo público o solicitar ingreso a uno privado',
    description:
      'Equipo público: ingreso inmediato. Equipo privado: solicitud pendiente para el líder.',
  })
  @ApiCreatedResponse({ type: JoinTeamResponseDto })
  @ApiResponse({ status: 409, description: 'Ya perteneces al equipo.' })
  joinTeam(
    @Param('teamId', new ParseUUIDPipe()) teamId: string,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<JoinTeamResponseDto> {
    return this.teams.join(user.userId, teamId);
  }

  @Get('equipos/:teamId/solicitudes')
  @Authorize('eventos', 'register')
  @ApiOperation({
    summary: 'Listar las solicitudes de ingreso (solo líder)',
  })
  @ApiOkResponse({ type: [JoinRequestDto] })
  @ApiResponse({ status: 403, description: 'No eres el líder del equipo.' })
  listJoinRequests(
    @Param('teamId', new ParseUUIDPipe()) teamId: string,
    @Query() query: ListJoinRequestsQueryDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<JoinRequestDto[]> {
    return this.teams.listJoinRequests(user.userId, teamId, query.status);
  }

  @Patch('equipos/:teamId/solicitudes/:requestId')
  @Authorize('eventos', 'register')
  @ApiOperation({
    summary: 'Aprobar o rechazar una solicitud de ingreso (solo líder)',
  })
  @ApiOkResponse({ type: JoinRequestDto })
  @ApiResponse({ status: 400, description: 'Resolución inválida.' })
  resolveJoinRequest(
    @Param('teamId', new ParseUUIDPipe()) teamId: string,
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
    @Body() dto: ResolveJoinRequestDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<JoinRequestDto> {
    return this.teams.resolveJoinRequest(
      user.userId,
      teamId,
      requestId,
      dto,
    );
  }

  @Post('inscripciones/:registrationId/pago-davipay')
  @Authorize('eventos', 'register')
  @ApiOperation({
    summary: 'Iniciar el pago con tarjeta de una inscripción',
    description:
      'Solo el jugador inscrito o el líder del equipo. Devuelve la sesión de checkout de DaviPay; la confirmación por webhook queda pendiente (ver ADR-007).',
  })
  @ApiCreatedResponse({ type: RegistrationCardPaymentResponseDto })
  @ApiResponse({ status: 409, description: 'Inscripción cerrada, gratuita o ya pagada.' })
  @ApiResponse({ status: 503, description: 'Pasarela de tarjeta no configurada.' })
  startCardPayment(
    @Param('registrationId', new ParseUUIDPipe()) registrationId: string,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<RegistrationCardPaymentResponseDto> {
    return this.payments.startCard(user.userId, registrationId);
  }
}

@ApiTags('eventos', 'Portal web')
@ApiBearerAuth()
@Controller('me/eventos')
@UseGuards(AuthorizationGuard)
export class MyEventosController {
  constructor(
    private readonly registrations: EventRegistrationsService,
    private readonly notifications: EventNotificationsService,
  ) {}

  @Get('inscripciones')
  @Authorize('eventos', 'read')
  @ApiOperation({
    summary: 'Listar mis inscripciones',
    description:
      'Incluye inscripciones individuales y las de equipos de los que soy integrante.',
  })
  @ApiOkResponse({ type: [MyRegistrationDto] })
  listMine(
    @Query() query: ListRegistrationsQueryDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<MyRegistrationDto[]> {
    return this.registrations.listMine(user.userId, query);
  }

  @Get('notificaciones')
  @Authorize('eventos', 'read')
  @ApiOperation({
    summary: 'Listar mis notificaciones de eventos',
    description:
      'Avisos in-app, del más nuevo al más viejo. `unreadOnly=true` filtra los pendientes de leer.',
  })
  @ApiOkResponse({ type: [EventNotificationDto] })
  listNotifications(
    @Query() query: ListEventNotificationsQueryDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<EventNotificationDto[]> {
    return this.notifications.listMine(user.userId, query);
  }

  @Patch('notificaciones/:notificationId/leida')
  @Authorize('eventos', 'read')
  @ApiOperation({
    summary: 'Marcar una notificación como leída',
    description: 'Idempotente: si ya estaba leída, devuelve la misma fila.',
  })
  @ApiOkResponse({ type: EventNotificationDto })
  @ApiResponse({ status: 404, description: 'Notificación no encontrada.' })
  markNotificationRead(
    @Param('notificationId', new ParseUUIDPipe()) notificationId: string,
    @CurrentUser() user: AuthenticatedPrincipal,
  ): Promise<EventNotificationDto> {
    return this.notifications.markRead(user.userId, notificationId);
  }
}
