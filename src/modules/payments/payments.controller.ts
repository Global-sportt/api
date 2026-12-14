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
import { PAYMENTS_RECAUDO_EXAMPLE } from '@/docs/swagger-examples';
import { ListPaymentsQueryDto } from './dto/list-payments-query.dto';
import { PaymentsPeriodQueryDto } from './dto/payments-period-query.dto';
import { PaymentsService } from './payments.service';
import type {
  PaginatedPaymentLedger,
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
      `${PERIOD_DESCRIPTION} Devuelve totales cobrados del rango completo y movimientos paginados con \`limit\` y \`cursor\`. \`paymentMethod\` filtra solo los movimientos; los totales siguen siendo los tres métodos. El recaudo incluye las reservas canceladas del rango (\`cancelledInRange\` y movimientos con \`status: cancelled\` y \`cancelledAt\`) sin sumarlas a lo cobrado. Con \`includeSummary=true\` añade el objeto \`summary\` (sustituye GET .../payments/summary).`,
  })
  @ApiOkResponse({
    description:
      'Movimientos del rango (incluidas canceladas) y totales cobrados por método.',
    schema: { example: PAYMENTS_RECAUDO_EXAMPLE },
  })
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
    deprecated: true,
    summary: 'Resumen de pagos del establecimiento por rango de fechas',
    description:
      `**Deprecado.** Preferir \`GET .../payments/recaudo?includeSummary=true\`. ${PERIOD_DESCRIPTION} Los totales se calculan con \`get_establishment_payment_movements\` en el mismo rango. Cobrado agrupa confirmed, checked_in, completed y no_show por método; las canceladas se informan aparte, igual que pending_payment y expired. Los importes van como string.`,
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
    deprecated: true,
    summary: 'Listar las reservas y su método de pago (tenant)',
    description:
      `**Deprecado.** Preferir \`GET .../payments/recaudo\`. ${PERIOD_DESCRIPTION} Los movimientos se leen con \`get_establishment_payment_movements\`, paginados por \`limit\` y \`cursor\` (más recientes primero). Incluye canceladas con \`cancelledAt\` derivado de \`updatedAt\`.`,
  })
  @ApiOkResponse({ description: 'Página de movimientos del rango.' })
  @ApiResponse({ status: 400, description: 'Rango de fechas inválido.' })
  @ApiResponse({ status: 403, description: 'Sin permiso report:read en la sede.' })
  @ApiResponse({ status: 404, description: 'La sede no existe.' })
  list(
    @Param('establishmentId') establishmentId: string,
    @Query() query: ListPaymentsQueryDto,
  ): Promise<PaginatedPaymentLedger> {
    return this.payments.list(establishmentId, query);
  }
}
