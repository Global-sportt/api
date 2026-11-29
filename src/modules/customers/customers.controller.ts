import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Authorize } from '../../common/authz/authorize.decorator';
import { AuthorizationGuard } from '../../common/authz/authorization.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CustomersService } from './customers.service';
import { EstablishmentCustomerDto } from './dto/customer-response.dto';
import { ListCustomersQueryDto } from './dto/list-customers-query.dto';

/**
 * Customer list of one establishment, used by the owner dashboard.
 *
 * `TenantGuard` resolves the tenant and requires an active membership (or a
 * platform admin); Cerbos `report:read` then checks the establishment scope
 * against the same path id, so staff/owner of another establishment are
 * denied even if they guess the id. The service always filters by the path
 * `establishmentId`, never by a client-supplied tenant.
 */
@ApiTags('customers')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/customers')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentCustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get()
  @Authorize('report', 'read')
  @ApiOperation({
    summary: 'Listar los clientes fieles del establecimiento',
    description:
      'Ranking de clientes (jugadores) con al menos una reserva no cancelada en la sede: cantidad de reservas no canceladas y fecha de la última, ordenado por cantidad descendente, última reserva descendente y id ascendente. Las reservas canceladas no cuentan ni fijan la última reserva. Cada cliente incluye `rank` (1 = más reservas). `limit` opcional entre 1 y 100 (por defecto 50) devuelve el top-N del ranking.',
  })
  @ApiOkResponse({
    type: [EstablishmentCustomerDto],
    description: 'Clientes del establecimiento.',
  })
  @ApiResponse({ status: 400, description: 'limit inválido.' })
  @ApiResponse({
    status: 403,
    description: 'Sin membresía activa o sin permiso report:read de la sede.',
  })
  @ApiResponse({ status: 404, description: 'Establecimiento no encontrado.' })
  list(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Query() query: ListCustomersQueryDto,
  ): Promise<EstablishmentCustomerDto[]> {
    return this.customers.listForEstablishment(establishmentId, query);
  }
}
