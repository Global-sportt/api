import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { IDEMPOTENCY_HEADER } from '@/common/http/idempotency-key';
import { TenantGuard } from '@/common/guards/tenant.guard';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import {
  CloseShiftDto,
  CreateShiftDto,
  CreateShiftWithdrawalDto,
  ListShiftsQueryDto,
  ReassignShiftDto,
  ReopenShiftDto,
} from './dto/shift.dto';
import { ShiftsService } from './shifts.service';

@ApiTags('shifts', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/shifts')
@UseGuards(TenantGuard, AuthorizationGuard)
export class ShiftsController {
  constructor(private readonly shifts: ShiftsService) {}

  @Post()
  @Authorize('shift', 'open')
  @ApiOperation({
    summary: 'Abrir un turno de la sede',
    description:
      'startTime/endTime son hora local de la sede; el intervalo es semiabierto. Un solape con otro turno abierto responde 409 SHIFT_OVERLAP.',
  })
  @ApiCreatedResponse({ description: 'Turno abierto' })
  open(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Body() dto: CreateShiftDto,
  ) {
    return this.shifts.open(user, establishmentId, dto);
  }

  @Get()
  @Authorize('shift', 'read')
  @ApiOperation({
    summary: 'Listar turnos por rango de fechas locales',
    description: 'Rango máximo de 92 días inclusivos.',
  })
  @ApiOkResponse({ description: 'Turnos del rango' })
  list(
    @Param('establishmentId') establishmentId: string,
    @Query() query: ListShiftsQueryDto,
  ) {
    return this.shifts.list(establishmentId, query);
  }

  @Get(':shiftId')
  @Authorize('shift', 'read')
  @ApiOperation({
    summary: 'Consultar un turno y su histórico de cierres',
  })
  @ApiOkResponse({ description: 'Turno con fotos de cierre' })
  get(
    @Param('establishmentId') establishmentId: string,
    @Param('shiftId') shiftId: string,
  ) {
    return this.shifts.get(establishmentId, shiftId);
  }

  @Get(':shiftId/withdrawals')
  @Authorize('shift', 'read')
  @ApiOperation({ summary: 'Consultar los retiros de caja de un turno' })
  @ApiOkResponse({ description: 'Retiros del turno' })
  withdrawals(
    @Param('establishmentId') establishmentId: string,
    @Param('shiftId') shiftId: string,
  ) {
    return this.shifts.listWithdrawals(establishmentId, shiftId);
  }

  @Post(':shiftId/withdrawals')
  @ApiHeader({
    name: IDEMPOTENCY_HEADER,
    required: true,
    description: 'Clave única del retiro. Reutilizar solo para reintentar el mismo retiro.',
  })
  @Authorize('shift', 'close')
  @HttpCode(201)
  @ApiOperation({
    summary: 'Registrar un retiro de caja de un turno abierto',
    description:
      'Requiere shift:close y establishment:update en la sede, además de openingVersion. Guarda el importe, quién registra y quién retira. Un turno cerrado responde 409.',
  })
  @ApiCreatedResponse({ description: 'Retiro registrado' })
  createWithdrawal(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('shiftId') shiftId: string,
    @Body() dto: CreateShiftWithdrawalDto,
    @Headers(IDEMPOTENCY_HEADER) key: string,
  ) {
    return this.shifts.createWithdrawal(user, establishmentId, shiftId, dto, key);
  }

  @Post(':shiftId/close')
  @Authorize('shift', 'close')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Cerrar el turno y congelar la foto',
    description:
      'El responsable declara su conteo. Otra persona con establishment:update confirma con cashCountId y un recuento independiente. Exige countedCashMinor, openingVersion, withdrawalsTotalMinor y cashSalesMinor observados al contar. Para conteos superiores a 9007199254740991 enviar una cadena decimal hasta 9223372036854775807. Reabrir, reasignar o modificar el efectivo de reservas invalida el conteo anterior (409 SHIFT_OPENING_CHANGED). Incluye confirmed, checked_in, completed y no_show; cancelled se informa aparte. Cerrar un turno ya cerrado responde 409 SHIFT_ALREADY_CLOSED.',
  })
  @ApiOkResponse({ description: 'Turno cerrado con su foto' })
  @ApiAcceptedResponse({ description: 'Conteo pendiente de verificación. El turno sigue abierto.' })
  async close(
    @Res({ passthrough: true }) response: Response,
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('shiftId') shiftId: string,
    @Body() dto: CloseShiftDto,
  ) {
    const result = await this.shifts.close(user, establishmentId, shiftId, dto);
    if (result.status === 'open') response.status(202);
    return result;
  }

  @Post(':shiftId/reopen')
  @Authorize('shift', 'reopen')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Reabrir un turno cerrado',
    description:
      'Solo dueño o plataforma. Enviar closeId de la foto vigente. Un cierre histórico exige verifiedOpeningCashMinor. La foto anterior se conserva y se marca como reabierta.',
  })
  @ApiOkResponse({ description: 'Turno reabierto' })
  reopen(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('shiftId') shiftId: string,
    @Body() dto: ReopenShiftDto,
  ) {
    return this.shifts.reopen(user, establishmentId, shiftId, dto);
  }

  @Patch(':shiftId/responsible')
  @Authorize('shift', 'reassign')
  @ApiOperation({
    summary: 'Reasignar el responsable autorizado de un turno abierto',
    description:
      'Solo dueño o plataforma. Requiere openingVersion. Cada reasignación incrementa la versión y deja un registro persistente con actor, anterior y nuevo.',
  })
  @ApiOkResponse({ description: 'Turno con el nuevo responsable' })
  reassign(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('shiftId') shiftId: string,
    @Body() dto: ReassignShiftDto,
  ) {
    return this.shifts.reassign(user, establishmentId, shiftId, dto);
  }
}
