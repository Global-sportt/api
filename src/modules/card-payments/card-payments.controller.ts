import {
  Body,
  Controller,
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
  ApiNotFoundResponse,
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
import { CardPaymentsService } from './card-payments.service';
import { CreateCardPaymentDto } from './dto/create-card-payment.dto';
import { CreateSettlementDto } from './dto/create-settlement.dto';
import { ListCardPaymentsQueryDto } from './dto/list-card-payments-query.dto';
import { MarkSettlementPaidDto } from './dto/mark-settlement-paid.dto';

@ApiTags('payments', 'Portal web', 'App móvil')
@ApiBearerAuth()
@Controller('me/bookings')
@UseGuards(AuthorizationGuard)
export class MyCardPaymentsController {
  constructor(private readonly payments: CardPaymentsService) {}

  @Post(':id/card-payment')
  @Authorize('booking', 'read')
  @ApiOperation({
    summary: 'Iniciar el pago con tarjeta de una reserva propia',
    description:
      'Devuelve el desglose (valor de la reserva, 2,65 % de plataforma, comisión estimada de la pasarela y total) y el `sessionId` con el que el portal abre el checkout. El formulario de la tarjeta lo presenta DaviPay: la API nunca recibe datos de la tarjeta. Repetir la llamada devuelve la misma sesión viva en lugar de crear otro cobro.',
  })
  @ApiCreatedResponse({ description: 'Sesión de pago creada o reutilizada.' })
  @ApiResponse({ status: 409, description: 'La reserva no está pendiente de pago o el hold expiró.' })
  @ApiResponse({ status: 503, description: 'Pago con tarjeta no habilitado.' })
  start(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateCardPaymentDto,
  ) {
    return this.payments.startForPlayer(user.userId, id, dto);
  }
}

@ApiTags('payments', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentCardPaymentsController {
  constructor(private readonly payments: CardPaymentsService) {}

  @Post('bookings/:bookingId/card-payment')
  @Authorize('booking', 'manage')
  @ApiOperation({
    summary: 'Iniciar el pago con tarjeta de una reserva (tenant)',
    description:
      'El staff cobra desde el portal. La sede sale del path y la reserva debe pertenecerle.',
  })
  @ApiCreatedResponse({ description: 'Sesión de pago creada o reutilizada.' })
  @ApiNotFoundResponse({ description: 'La reserva no pertenece a la sede.' })
  start(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
    @Body() dto: CreateCardPaymentDto,
  ) {
    return this.payments.startForTenant(
      user.userId,
      establishmentId,
      bookingId,
      dto,
    );
  }

  @Get('card-payments')
  @Authorize('payment', 'read')
  @ApiOperation({
    summary: 'Libro de pagos con tarjeta y estado de liquidación',
    description:
      'Cada pago trae el desglose completo: valor de la reserva, 2,65 % de plataforma, comisión estimada y total. Los importes van como string. Los totales separan lo pendiente de liquidar, lo ya agrupado en una liquidación, lo pagado a la sede y lo cobrado sin reserva viva (`paid_unmatched`, para devolver).',
  })
  @ApiOkResponse({ description: 'Pagos y totales de la sede.' })
  @ApiResponse({ status: 403, description: 'Sin permiso payment:read en la sede.' })
  list(
    @Param('establishmentId') establishmentId: string,
    @Query() query: ListCardPaymentsQueryDto,
  ) {
    return this.payments.list(establishmentId, query);
  }

  @Get('settlements')
  @Authorize('payment', 'read')
  @ApiOperation({ summary: 'Liquidaciones de la sede' })
  @ApiOkResponse({ description: 'Lotes de liquidación con su estado, fecha y referencia.' })
  listSettlements(@Param('establishmentId') establishmentId: string) {
    return this.payments.listSettlements(establishmentId);
  }

  @Post('settlements')
  @Authorize('payment', 'settle')
  @HttpCode(201)
  @ApiOperation({
    summary: 'Agrupar los pagos aprobados en una liquidación',
    description:
      'Toma los pagos aprobados que aún no están en ninguna liquidación y crea un lote pendiente por la suma del valor de las reservas: eso es lo que recibe la sede.',
  })
  @ApiCreatedResponse({ description: 'Liquidación pendiente creada.' })
  @ApiResponse({ status: 409, description: 'No hay nada que liquidar o hay monedas mezcladas.' })
  createSettlement(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Body() dto: CreateSettlementDto,
  ) {
    return this.payments.createSettlement(
      user.userId,
      establishmentId,
      dto,
    );
  }

  @Patch('settlements/:settlementId')
  @Authorize('payment', 'settle')
  @ApiOperation({
    summary: 'Marcar una liquidación como pagada',
    description:
      'Guarda la fecha y la referencia bancaria. Repetirlo sobre una liquidación ya pagada la devuelve sin cambios.',
  })
  @ApiOkResponse({ description: 'Liquidación pagada.' })
  @ApiNotFoundResponse({ description: 'La liquidación no existe en esa sede.' })
  markSettlementPaid(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('settlementId', new ParseUUIDPipe()) settlementId: string,
    @Body() dto: MarkSettlementPaidDto,
  ) {
    return this.payments.markSettlementPaid(
      user.userId,
      establishmentId,
      settlementId,
      dto,
    );
  }
}
