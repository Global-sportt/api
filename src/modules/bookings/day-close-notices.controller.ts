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
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { TenantGuard } from '@/common/guards/tenant.guard';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { DAY_CLOSE_NOTICES_EXAMPLE } from '@/docs/swagger-examples';
import { ListDayCloseNoticesQueryDto } from './dto/list-day-close-notices-query.dto';
import { EstablishmentNoticesService } from './establishment-notices.service';

/**
 * Bandeja de avisos del cierre diario de una sede.
 *
 * Reutiliza `day:close`, el permiso que ya gobierna el cierre y su consulta.
 * El staff también lo tiene, pero el aviso `cierre.dia_cerrado` se dirige solo
 * al Dueño: el servicio filtra por `recipientUserId` + `establishmentId`, así
 * que el staff no recibe avisos ajenos (lista vacía) y otra sede no ve este
 * buzón. No se compara ningún nombre de rol en el controlador.
 */
@ApiTags('day-closes', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/day-close-notices')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentDayCloseNoticesController {
  constructor(private readonly notices: EstablishmentNoticesService) {}

  @Get()
  @Authorize('day', 'close')
  @ApiOperation({
    summary: 'Listar mis avisos de cierre diario',
    description:
      'Devuelve los avisos `cierre.dia_cerrado` dirigidos al usuario autenticado en la sede del path, con la fecha del cierre, el resumen persistido de importes y el enlace exacto /establecimientos/{id}/cierres/{fecha}. El personal no recibe avisos que no le fueron dirigidos.',
  })
  @ApiOkResponse({
    description: 'Avisos de cierre del usuario en la sede.',
    schema: { example: DAY_CLOSE_NOTICES_EXAMPLE },
  })
  list(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Query() query: ListDayCloseNoticesQueryDto,
  ) {
    return this.notices.listDayClosedForRecipient(
      user.userId,
      establishmentId,
      query.limit,
    );
  }
}
