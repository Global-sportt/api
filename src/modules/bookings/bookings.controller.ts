import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { TenantGuard } from '@/common/guards/tenant.guard';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import {
  IDEMPOTENCY_HEADER,
  IDEMPOTENT_REPLAY_HEADER,
} from './booking.constants';
import { BookingsService } from './bookings.service';
import { AgendaQueryDto } from './dto/agenda-query.dto';
import { CreateBookingDto } from './dto/create-booking.dto';
import { CreateTenantBookingDto } from './dto/create-tenant-booking.dto';
import { ListBookingsQueryDto } from './dto/list-bookings-query.dto';
import { BookingWithPlayerContactResponseDto } from './dto/booking-with-player-contact-response.dto';
import { PaymentLinkEmailResponseDto } from './dto/payment-link-email-response.dto';
import { PaymentReminderResponseDto } from './dto/payment-reminder-response.dto';
import { SendPaymentReminderDto } from './dto/send-payment-reminder.dto';
import { TransferInstructionsResponseDto } from './dto/transfer-instructions-response.dto';
import { UpdateBookingStatusDto } from './dto/update-booking-status.dto';
import {
  BOOKING_RESPONSE_EXAMPLE,
  CREATE_BOOKING_EXAMPLES,
  CREATE_TENANT_BOOKING_EXAMPLES,
} from '@/docs/swagger-examples';

@ApiTags('bookings', 'Portal web', 'App móvil')
@ApiBearerAuth()
@Controller('bookings')
@UseGuards(AuthorizationGuard)
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  @Post()
  @Authorize('booking', 'create')
  @ApiOperation({
    summary: 'Crear una reserva propia (jugador autenticado)',
    description:
      'El jugador y el precio se resuelven en el servidor. El inicio y el fin se eligen sobre la grilla: si la reserva abarca varias franjas consecutivas, el servidor suma sus precios y conserva la duración exacta. Un Idempotency-Key repetido devuelve 200 con el estado actual.',
  })
  @ApiHeader({
    name: IDEMPOTENCY_HEADER,
    required: false,
    description: 'Clave opcional de idempotencia por actor.',
  })
  @ApiBody({
    type: CreateBookingDto,
    description:
      '`paymentMethod` es obligatorio: cash, transfer o card. La tarjeta se cobra en el checkout de DaviPay.',
    examples: CREATE_BOOKING_EXAMPLES,
  })
  @ApiCreatedResponse({
    description: 'Reserva creada',
    schema: { example: BOOKING_RESPONSE_EXAMPLE },
  })
  @ApiOkResponse({ description: 'Replay idempotente de una reserva existente' })
  async create(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() dto: CreateBookingDto,
    @Headers(IDEMPOTENCY_HEADER) idempotencyKey: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    const result = await this.bookings.createForPlayer(
      user.userId,
      dto,
      idempotencyKey,
    );

    sendBookingResult(response, result);
  }
}

@ApiTags('bookings', 'Portal web', 'App móvil')
@ApiBearerAuth()
@Controller('me/bookings')
@UseGuards(AuthorizationGuard)
export class MyBookingsController {
  constructor(private readonly bookings: BookingsService) {}

  @Get()
  @Authorize('booking', 'read')
  @ApiOperation({
    summary: 'Listar mis reservas',
    description:
      'Siempre limitado a playerId = principal.id, incluso para platform-admin. Paginado con `limit` y `cursor` (`items`, `nextCursor`, `hasMore`). El filtro `date` se ignora.',
  })
  @ApiOkResponse({ description: 'Página de reservas propias' })
  list(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Query() query: ListBookingsQueryDto,
  ) {
    return this.bookings.listMine(user.userId, query);
  }

  @Get(':id')
  @Authorize('booking', 'read')
  @ApiOperation({ summary: 'Consultar una reserva propia' })
  @ApiOkResponse({ description: 'Reserva propia con establishment (name, slug, timezone), space (name, slug) y paymentStatus. Con tarjeta es el estado del último intento y `pending` si todavía no hay intentos; con efectivo o transferencia es null cuando no hay evidencia de pago. No incluye llave ni credenciales.' })
  get(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.bookings.getMine(user.userId, id);
  }

  @Get(':id/transfer-instructions')
  @Authorize('booking', 'read')
  @ApiOperation({
    summary: 'Consultar la llave de transferencia de una reserva propia',
    description:
      'Solo el jugador dueño, solo si la reserva se paga por transferencia y está confirmada o pendiente de pago vigente. Devuelve la llave congelada al crear la reserva; una llave rotada después no cambia reservas existentes. Cualquier otra reserva responde 404 o 409 sin exponer la llave.',
  })
  @ApiOkResponse({
    description: 'Llave de transferencia vigente al crear la reserva',
    type: TransferInstructionsResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'La reserva no existe o no pertenece al jugador.',
  })
  @ApiConflictResponse({
    description:
      'La reserva no es por transferencia, no está activa, el hold pendiente expiró o no tiene llave asociada.',
  })
  getTransferInstructions(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.bookings.getTransferInstructions(user.userId, id);
  }

  @Post(':id/cancel')
  @Authorize('booking', 'cancel')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Cancelar una reserva propia',
    description:
      'Solo antes de startsAt y en estados pending_payment/confirmed. Una reserva ajena responde 404.',
  })
  @ApiOkResponse({ description: 'Reserva cancelada' })
  cancel(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.bookings.cancelMine(user.userId, id);
  }
}

@ApiTags('bookings', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/bookings')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentBookingsController {
  constructor(private readonly bookings: BookingsService) {}

  @Get()
  @Authorize('booking', 'read')
  @ApiOperation({ summary: 'Listar reservas del establecimiento (tenant)' })
  @ApiOkResponse({ description: 'Reservas del establecimiento' })
  list(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Query() query: ListBookingsQueryDto,
  ) {
    return this.bookings.listTenant(user.userId, establishmentId, query);
  }

  @Get(':bookingId/with-player-contact')
  @Authorize('booking', 'read')
  @ApiOperation({
    summary: 'Reserva con contacto del jugador (tenant)',
    description:
      'Devuelve la reserva y el correo/celular del jugador mediante la función SQL `get_booking_with_player_contact`. El listado de reservas no incluye estos campos.',
  })
  @ApiOkResponse({ type: BookingWithPlayerContactResponseDto })
  getWithPlayerContact(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
  ) {
    return this.bookings.getWithPlayerContact(
      user.userId,
      establishmentId,
      bookingId,
    );
  }

  @Post()
  @Authorize('booking', 'create')
  @ApiOperation({
    summary: 'Crear una reserva para un jugador (tenant)',
    description:
      'staff/owner reserva para un jugador activo del establecimiento del path. El precio se resuelve en el servidor y el inicio/fin elegidos pueden cubrir varias franjas consecutivas de la grilla.',
  })
  @ApiHeader({
    name: IDEMPOTENCY_HEADER,
    required: false,
    description: 'Clave opcional de idempotencia por actor.',
  })
  @ApiBody({ type: CreateTenantBookingDto, examples: CREATE_TENANT_BOOKING_EXAMPLES })
  @ApiCreatedResponse({
    description: 'Reserva creada',
    schema: { example: BOOKING_RESPONSE_EXAMPLE },
  })
  @ApiOkResponse({ description: 'Replay idempotente de una reserva existente' })
  async create(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Body() dto: CreateTenantBookingDto,
    @Headers(IDEMPOTENCY_HEADER) idempotencyKey: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    const result = await this.bookings.createForTenant(
      user.userId,
      establishmentId,
      dto,
      idempotencyKey,
    );

    sendBookingResult(response, result);
  }

  @Post(':bookingId/approve')
  @Authorize('booking', 'confirm')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Aprobar una reserva desde el aviso (tenant)',
    description:
      'Confirma una reserva pendiente con el grafo de estados existente. Exige booking:confirm; PATCH .../status sigue exigiendo booking:manage.',
  })
  @ApiOkResponse({ description: 'Reserva confirmada' })
  approve(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
  ) {
    return this.bookings.approve(user.userId, establishmentId, bookingId);
  }

  @Post(':bookingId/deny')
  @Authorize('booking', 'cancel')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Denegar una reserva desde el aviso (tenant)',
    description:
      'Cancela una reserva pendiente o confirmada con el grafo de estados existente. Exige booking:cancel; PATCH .../status sigue exigiendo booking:manage.',
  })
  @ApiOkResponse({ description: 'Reserva cancelada' })
  deny(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
  ) {
    return this.bookings.deny(user.userId, establishmentId, bookingId);
  }

  @Post(':bookingId/payment-reminder')
  @Authorize('booking', 'manage')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Recordatorio push de cobro (tenant)',
    description:
      'No realiza cobros: envía al jugador un push con los datos de la reserva pendiente de pago. Máximo un envío cada cuatro horas por reserva.',
  })
  @ApiOkResponse({ type: PaymentReminderResponseDto })
  sendPaymentReminder(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
    @Body() dto: SendPaymentReminderDto,
  ) {
    return this.bookings.sendPaymentReminder(
      user.userId,
      establishmentId,
      bookingId,
      dto,
    );
  }

  @Post(':bookingId/payment-link-email')
  @Authorize('booking', 'manage')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Reenviar enlace de pago por correo (tenant)',
    description:
      'Envía al jugador un correo con el enlace público de pago (`/pagar/reserva/:id`). Reservas `pending_payment` con tarjeta. Máximo un envío cada cuatro horas por reserva.',
  })
  @ApiOkResponse({ type: PaymentLinkEmailResponseDto })
  sendPaymentLinkEmail(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
  ) {
    return this.bookings.sendPaymentLinkEmail(
      user.userId,
      establishmentId,
      bookingId,
    );
  }

  @Patch(':bookingId/status')
  @Authorize('booking', 'manage')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Cambiar el estado de una reserva (tenant)',
    description:
      'Aplica el grafo de transiciones; un hold vencido no se puede confirmar.',
  })
  @ApiOkResponse({ description: 'Reserva actualizada' })
  updateStatus(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
    @Body() dto: UpdateBookingStatusDto,
  ) {
    return this.bookings.updateStatus(
      user.userId,
      establishmentId,
      bookingId,
      dto.status,
    );
  }
}

@ApiTags('bookings', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/agenda')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentAgendaController {
  constructor(private readonly bookings: BookingsService) {}

  @Get()
  @Authorize('booking', 'read')
  @ApiOperation({
    summary: 'Agenda diaria del establecimiento',
    description:
      'Agrupa las reservas por cancha para la fecha local del establecimiento. Incluye todas las canchas, también las que no tienen reservas, y totales por estado.',
  })
  @ApiOkResponse({ description: 'Agenda del día agrupada por cancha.' })
  agenda(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Query() query: AgendaQueryDto,
  ) {
    return this.bookings.getAgenda(user.userId, establishmentId, query.date);
  }
}

function sendBookingResult(
  response: Response,
  result: {
    booking: unknown;
    replay: boolean;
  },
): void {
  response.status(result.replay ? 200 : 201);
  if (result.replay) {
    response.setHeader(IDEMPOTENT_REPLAY_HEADER, 'true');
  }
  response.json(result.booking);
}
