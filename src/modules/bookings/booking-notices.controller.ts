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
  ApiTags,
} from '@nestjs/swagger';
import { Authorize } from '../../common/authz/authorize.decorator';
import { AuthorizationGuard } from '../../common/authz/authorization.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { TenantGuard } from '../../common/guards/tenant.guard';
import type { AuthenticatedPrincipal } from '../../common/types/express';
import { BookingNoticesService } from './booking-notices.service';
import { ListBookingNoticesQueryDto } from './dto/list-booking-notices-query.dto';

/**
 * Internal booking notice inbox of an establishment.
 *
 * Authorization reuses `booking:read`: the notice is a shortcut to a booking
 * the caller can already read, and the service additionally requires a
 * delivery addressed to the caller. Reusing the existing permission avoids a
 * new grant that every current owner/staff group would need to receive before
 * the endpoint works.
 */
@ApiTags('bookings')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/booking-notices')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentBookingNoticesController {
  constructor(private readonly notices: BookingNoticesService) {}

  @Get()
  @Authorize('booking', 'read')
  @ApiOperation({
    summary: 'Listar mis avisos internos de reservas',
    description:
      'Devuelve los avisos del establecimiento dirigidos al usuario autenticado (Administrador siempre; Dueño solo con notifyOwnerOnBooking). Cada aviso incluye bookingId para abrir la reserva y aprobarla o denegarla.',
  })
  @ApiOkResponse({ description: 'Avisos internos del usuario en la sede.' })
  list(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Query() query: ListBookingNoticesQueryDto,
  ) {
    return this.notices.listForRecipient(user.userId, establishmentId, query);
  }
}
