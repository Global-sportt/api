import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { PlanCapabilityGuard } from '@/common/plans/plan-capability.guard';
import { RequiresCapability } from '@/common/plans/requires-capability.decorator';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { CallsService } from './calls.service';
import type { CallResponse, CallSummaryPageResponse } from './calls.types';
import { CreateCallDto } from './dto/create-call.dto';
import { ListCallsQueryDto } from './dto/list-calls-query.dto';

/**
 * Convocatorias de un jugador sobre sus propias reservas.
 *
 * `PlanCapabilityGuard` corre después del permiso de grupo y resuelve la sede
 * desde `:bookingId` (la ruta no lleva la sede en el path), así que la
 * capacidad `convocatorias.lanzar` se comprueba antes del controlador.
 */
@ApiTags('calls', 'App móvil')
@ApiBearerAuth()
@Controller('me/bookings')
@UseGuards(AuthorizationGuard, PlanCapabilityGuard)
export class MyBookingCallsController {
  constructor(private readonly calls: CallsService) {}

  @Post(':bookingId/call')
  @Authorize('call', 'create')
  @RequiresCapability('convocatorias.lanzar')
  @ApiOperation({
    summary: 'Lanzar una convocatoria sobre una reserva propia',
    description:
      'Solo el jugador de la reserva (no quien la creó, si fue el personal), solo sobre una reserva confirmada, y solo si el plan de la sede de la reserva incluye `convocatorias.lanzar` (si no, 403 CAPABILITY_DENIED antes del controlador; un `establishmentId` en la query no cambia la sede evaluada). Descripción y cupos son obligatorios. Una reserva admite una sola convocatoria: el segundo intento responde 409.',
  })
  @ApiCreatedResponse({ description: 'Convocatoria creada.' })
  @ApiConflictResponse({
    description:
      'La reserva no está confirmada, ya tiene convocatoria o los cupos no son válidos.',
  })
  @ApiForbiddenResponse({
    description: 'Sin permiso o sin la capacidad convocatorias.lanzar.',
  })
  @ApiNotFoundResponse({
    description: 'La reserva no existe o no pertenece al jugador.',
  })
  create(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
    @Body() dto: CreateCallDto,
  ): Promise<CallResponse> {
    return this.calls.createForBooking(user.userId, bookingId, dto);
  }
}

/**
 * Consulta y adhesión a convocatorias.
 *
 * Cualquier usuario autenticado puede ver una convocatoria y adherirse: no
 * hace falta plan, lo paga quien convoca.
 */
@ApiTags('calls', 'App móvil')
@ApiBearerAuth()
@Controller('calls')
@UseGuards(AuthorizationGuard)
export class CallsController {
  constructor(private readonly calls: CallsService) {}

  @Get()
  @Authorize('call', 'read')
  @ApiOperation({
    summary: 'Listar convocatorias abiertas',
    description:
      'Requiere `call:read`. Solo convocatorias con estado `open`, de la más reciente a la más antigua, paginadas con `limit` y `cursor`. No devuelve datos personales: ni el organizador, ni la reserva, ni las identidades de los participantes; solo los conteos de cupos y si el solicitante ya está dentro (`joinedByMe`) o la organizó (`organizedByMe`).',
  })
  @ApiOkResponse({ description: 'Página de convocatorias abiertas.' })
  @ApiForbiddenResponse({ description: 'Sin permiso call:read.' })
  list(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Query() query: ListCallsQueryDto,
  ): Promise<CallSummaryPageResponse> {
    return this.calls.listOpen(user.userId, query);
  }

  @Get(':callId')
  @Authorize('call', 'read')
  @ApiOperation({
    summary: 'Consultar una convocatoria',
    description:
      'Visible para cualquier usuario autenticado, para que pueda adherirse. Devuelve cupos, adhesiones y organizador.',
  })
  @ApiOkResponse({ description: 'Convocatoria con sus adhesiones.' })
  @ApiNotFoundResponse({ description: 'La convocatoria no existe.' })
  get(
    @Param('callId', new ParseUUIDPipe()) callId: string,
  ): Promise<CallResponse> {
    return this.calls.get(callId);
  }

  @Post(':callId/join')
  @Authorize('call', 'join')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Adherirse a una convocatoria',
    description:
      'Idempotente en la negación: repetir la adhesión responde 409 y no duplica la fila. El cupo se reserva con bloqueo de fila, así que dos peticiones simultáneas por el último cupo no lo superan. Una convocatoria cuya reserva se canceló responde 409 `CALL_BOOKING_CANCELLED` y deja de listarse. El organizador no ocupa cupo.',
  })
  @ApiOkResponse({ description: 'Adhesión registrada; devuelve la convocatoria.' })
  @ApiConflictResponse({
    description:
      'Ya adherido, sin cupos, convocatoria cerrada, reserva cancelada o el organizador intenta adherirse.',
  })
  @ApiNotFoundResponse({ description: 'La convocatoria no existe.' })
  join(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('callId', new ParseUUIDPipe()) callId: string,
  ): Promise<CallResponse> {
    return this.calls.join(callId, user.userId);
  }
}
