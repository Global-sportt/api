import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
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
import { MonthlyReportQueryDto } from './dto/monthly-report-query.dto';
import {
  MonthlyReportService,
  type MonthlyReportResponse,
} from './reports.service';

/**
 * Monthly report of one establishment.
 *
 * `TenantGuard` resolves the tenant and requires an active membership (or a
 * platform-admin bypass); Cerbos `report:read` then checks the establishment
 * scope against the path id. The service additionally restricts the audience
 * to the owner of the establishment and the platform-admin (Maestro), because
 * staff also holds `report:read` but must not see the owner summary.
 */
@ApiTags('reports', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/reports')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentReportsController {
  constructor(private readonly reports: MonthlyReportService) {}

  @Get('monthly')
  @Authorize('report', 'read')
  @ApiOperation({
    summary: 'Resumen mensual de la sede',
    description:
      'Mes local de la sede (`month=YYYY-MM`; por defecto el mes actual en la zona horaria de la sede). Agrupa las reservas no canceladas por efectivo, transferencia y tarjeta con su valor final guardado; las canceladas se informan aparte conservando su valor original y método. La lista incluye todas las reservas del mes (también canceladas) con cancha, fecha y horario locales, cliente, original, descuento, final, método y estado. Solo el dueño de la sede o el Maestro (platform-admin) seleccionando la sede.',
  })
  @ApiOkResponse({ description: 'Resumen y reservas del mes solicitado.' })
  @ApiResponse({
    status: 400,
    description: 'month inválido (formato YYYY-MM o mes fuera de rango).',
  })
  @ApiResponse({
    status: 403,
    description:
      'Sin membresía activa, sin report:read de la sede o rol distinto de dueño/Maestro.',
  })
  @ApiResponse({ status: 404, description: 'Establecimiento no encontrado.' })
  getMonthlyReport(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Query() query: MonthlyReportQueryDto,
  ): Promise<MonthlyReportResponse> {
    return this.reports.getMonthlyReport(
      user.userId,
      establishmentId,
      query,
    );
  }
}
