import {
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
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Authorize } from '../../common/authz/authorize.decorator';
import { AuthorizationGuard } from '../../common/authz/authorization.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { TenantGuard } from '../../common/guards/tenant.guard';
import type { AuthenticatedPrincipal } from '../../common/types/express';
import { BOOKING_NOTICES_EXAMPLE } from '../../docs/swagger-examples';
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
@ApiTags('bookings', 'Portal web', 'App móvil')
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
      'Devuelve los avisos del establecimiento dirigidos al usuario autenticado (Administrador siempre; Dueño solo con notifyOwnerOnBooking). Cada aviso incluye kind (created | cancelled), bookingId para abrir la reserva y url, y conserva el método de pago original, el importe y la franja con que se emitió. Con unread=true solo devuelve los que aún no marcó como leídos.',
  })
  @ApiOkResponse({
    description: 'Avisos internos del usuario en la sede.',
    schema: { example: BOOKING_NOTICES_EXAMPLE },
  })
  list(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Query() query: ListBookingNoticesQueryDto,
  ) {
    return this.notices.listForRecipient(user.userId, establishmentId, query);
  }

  @Post(':noticeId/read')
  @HttpCode(200)
  @Authorize('booking', 'read')
  @ApiOperation({
    summary: 'Marcar un aviso propio como leído',
    description:
      'Solo marca la entrega del usuario autenticado en la sede del path. Un aviso ajeno responde 404 NOTICE_NOT_FOUND. Repetir la marca devuelve el mismo readAt.',
  })
  @ApiOkResponse({ description: 'Aviso marcado como leído.' })
  markRead(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('noticeId', new ParseUUIDPipe()) noticeId: string,
  ) {
    return this.notices.markRead(user.userId, establishmentId, noticeId);
  }
}
