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
  ListRegistrationsQueryDto,
  RegisterRegistrationPaymentDto,
  RegistrationDto,
  RegistrationPaymentResponseDto,
  RegistrationWithCompetitorDto,
  UpdateRegistrationStatusDto,
} from './dto/registration.dto';
import { EventRegistrationsService } from './event-registrations.service';

/**
 * Inscripciones de una competencia de la sede y su pago manual.
 *
 * Mismo prefijo de ruta y guards que `EstablishmentEventosController`; el
 * servicio exige gestión de la sede (`eventos:manage` + `eventos.gestionar`).
 */
@ApiTags('eventos', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/eventos')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentEventosRegistrationsController {
  constructor(private readonly registrations: EventRegistrationsService) {}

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
}
