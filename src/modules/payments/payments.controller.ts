import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { TenantGuard } from '@/common/guards/tenant.guard';
import { ListPaymentsQueryDto } from './dto/list-payments-query.dto';
import { PaymentsPeriodQueryDto } from './dto/payments-period-query.dto';
import { PaymentsService } from './payments.service';
import type {
  PaymentLedgerEntry,
  PaymentsRecaudoResponse,
  PaymentsSummary,
} from './payments.types';

const PERIOD_DESCRIPTION =
  '`from` y `to` son días locales del establecimiento (YYYY-MM-DD) e inclusivos; el filtro se aplica sobre `startsAt`. Por defecto, `to` es el día local actual y `from` el día 1 de ese mes. Máximo 366 días.';

@ApiTags('payments', 'Portal web', 'App móvil')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/payments')
@UseGuards(TenantGuard, AuthorizationGuard)
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('recaudo')
  @Authorize('report', 'read')
  @ApiOperation({
    summary: 'Recaudo del establecimiento (movimientos y totales por método)',
    description:
      `${PERIOD_DESCRIPTION} Una sola llamada devuelve el listado de movimientos (vía \`get_establishment_payment_movements\`) y los totales cobrados por efectivo, transferencia y tarjeta en el mismo rango. \`paymentMethod\` filtra solo los movimientos; los totales siguen siendo los tres métodos.`,
  })
  @ApiOkResponse({ description: 'Movimientos del rango y totales cobrados por método.' })
  @ApiResponse({ status: 400, description: 'Rango de fechas inválido.' })
  @ApiResponse({ status: 403, description: 'Sin permiso report:read en la sede.' })
  @ApiResponse({ status: 404, description: 'La sede no existe.' })
  recaudo(
    @Param('establishmentId') establishmentId: string,
    @Query() query: ListPaymentsQueryDto,
  ): Promise<PaymentsRecaudoResponse> {
    return this.payments.recaudo(establishmentId, query);
  }

  @Get('summary')
  @Authorize('report', 'read')
  @ApiOperation({
    summary: 'Resumen de pagos del establecimiento por rango de fechas',
    description:
      `${PERIOD_DESCRIPTION} Los totales se calculan con \`get_establishment_payment_movements\` en el mismo rango. Cobrado agrupa confirmed, checked_in, completed y no_show por método; las canceladas se informan aparte, igual que pending_payment y expired. Los importes van como string.`,
  })
  @ApiOkResponse({ description: 'Totales del rango solicitado.' })
  @ApiResponse({ status: 400, description: 'Rango de fechas inválido.' })
  @ApiResponse({ status: 403, description: 'Sin permiso report:read en la sede.' })
  @ApiResponse({ status: 404, description: 'La sede no existe.' })
  summary(
    @Param('establishmentId') establishmentId: string,
    @Query() query: PaymentsPeriodQueryDto,
  ): Promise<PaymentsSummary> {
    return this.payments.summary(establishmentId, query);
  }

  @Get()
  @Authorize('report', 'read')
  @ApiOperation({
    summary: 'Listar las reservas y su método de pago (tenant)',
    description:
      `${PERIOD_DESCRIPTION} Los movimientos se leen con la función SQL \`get_establishment_payment_movements\` (filtro opcional por \`paymentMethod\`). Incluye las reservas canceladas; en ellas \`cancelledAt\` se deriva de \`updatedAt\` y en el resto es null.`,
  })
  @ApiOkResponse({ description: 'Reservas del rango, ordenadas por inicio.' })
  @ApiResponse({ status: 400, description: 'Rango de fechas inválido.' })
  @ApiResponse({ status: 403, description: 'Sin permiso report:read en la sede.' })
  @ApiResponse({ status: 404, description: 'La sede no existe.' })
  list(
    @Param('establishmentId') establishmentId: string,
    @Query() query: ListPaymentsQueryDto,
  ): Promise<PaymentLedgerEntry[]> {
    return this.payments.list(establishmentId, query);
  }
}
