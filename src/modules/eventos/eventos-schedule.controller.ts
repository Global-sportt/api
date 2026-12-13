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
  CreateMatchDto,
  ListMatchesQueryDto,
  MatchDto,
  RegisterMatchResultDto,
} from './dto/match.dto';
import {
  CreateScheduleBlockDto,
  ListCalendarQueryDto,
  ScheduleBlockDto,
  UpdateScheduleBlockDto,
} from './dto/schedule.dto';
import { EventMatchesService } from './event-matches.service';
import { EventScheduleService } from './event-schedule.service';

/**
 * Partidos, resultados y calendario de una competencia de la sede.
 *
 * Mismo prefijo de ruta y guards que `EstablishmentEventosController`. El
 * bloque de calendario reserva la cancha y exige gestión de la sede del bloque
 * (`EventVenueAccessService`), no solo la de la ruta.
 */
@ApiTags('eventos', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/eventos')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentEventosScheduleController {
  constructor(
    private readonly matches: EventMatchesService,
    private readonly schedule: EventScheduleService,
  ) {}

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
}
