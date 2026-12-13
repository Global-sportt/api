import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { TenantGuard } from '@/common/guards/tenant.guard';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { CreditsService } from './credits.service';
import { CreateCreditDto } from './dto/create-credit.dto';
import { ListCreditsQueryDto } from './dto/list-credits-query.dto';
import { RecordCreditPaymentDto } from './dto/record-credit-payment.dto';

const FILTER_DESCRIPTION =
  '`nationalId`, `status` y el rango de creación (`from`/`to`, días locales de la sede, inclusivos) se combinan con AND. `from` no puede ser posterior a `to` y el rango máximo es de 366 días.';

@ApiTags('credits', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/credits')
@UseGuards(TenantGuard, AuthorizationGuard)
export class CreditsController {
  constructor(private readonly credits: CreditsService) {}

  @Post()
  @Authorize('credit', 'manage')
  @ApiOperation({
    summary: 'Abrir una cuenta por cobrar desde una reserva',
    description:
      'Congela el deudor, la cédula, la cancha, el horario y el valor de la reserva. El importe se calcula en el servidor desde `booking.totalMinor`; una reserva ya acreditada responde 409.',
  })
  @ApiCreatedResponse({ description: 'Crédito abierto.' })
  @ApiNotFoundResponse({ description: 'La reserva no existe en la sede.' })
  @ApiConflictResponse({
    description: 'La reserva no es cobrable o ya tiene un crédito.',
  })
  create(
    @Param('establishmentId') establishmentId: string,
    @Body() dto: CreateCreditDto,
  ) {
    return this.credits.create(establishmentId, dto);
  }

  @Get()
  @Authorize('credit', 'read')
  @ApiOperation({
    summary: 'Listar créditos de la sede',
    description: `${FILTER_DESCRIPTION} Paginado por \`limit\` y \`cursor\` (más recientes primero). Cada fila incluye cliente, cédula, cancha, horario, estado, total, abonado y saldo.`,
  })
  @ApiOkResponse({ description: 'Página de créditos.' })
  list(
    @Param('establishmentId') establishmentId: string,
    @Query() query: ListCreditsQueryDto,
  ) {
    return this.credits.list(establishmentId, query);
  }

  @Get('export')
  @Authorize('credit', 'read')
  @ApiProduces(
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  )
  @ApiOperation({
    summary: 'Exportar a XLSX todos los créditos filtrados',
    description: `${FILTER_DESCRIPTION} Ignora \`limit\` y \`cursor\`: exporta todos los resultados del filtro. Columnas: cliente, cédula, reserva, fecha, horario, valor, abonado, saldo y estado.`,
  })
  @ApiOkResponse({ description: 'Archivo XLSX real.' })
  async export(
    @Param('establishmentId') establishmentId: string,
    @Query() query: ListCreditsQueryDto,
    @Res() response: Response,
  ): Promise<void> {
    const file = await this.credits.export(establishmentId, query);

    response.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${file.filename}"`,
    );
    response.setHeader('Content-Length', String(file.content.length));
    response.end(file.content);
  }

  @Get(':creditId')
  @Authorize('credit', 'read')
  @ApiOperation({
    summary: 'Detalle de un crédito con su historial de abonos',
    description:
      'Un crédito de otra sede responde 404. Los abonos se ordenan del más reciente al más antiguo.',
  })
  @ApiOkResponse({ description: 'Crédito con historial.' })
  @ApiNotFoundResponse({ description: 'El crédito no existe en la sede.' })
  get(
    @Param('establishmentId') establishmentId: string,
    @Param('creditId', new ParseUUIDPipe()) creditId: string,
  ) {
    return this.credits.getDetail(establishmentId, creditId);
  }

  @Post(':creditId/payments')
  @Authorize('credit', 'manage')
  @ApiOperation({
    summary: 'Registrar un abono parcial o total',
    description:
      'El saldo se calcula en el servidor dentro de una transacción que bloquea el crédito, por lo que dos abonos concurrentes no pueden sobreabonar. Un abono igual al saldo cierra el crédito; uno mayor responde 409.',
  })
  @ApiCreatedResponse({ description: 'Abono registrado.' })
  @ApiNotFoundResponse({ description: 'El crédito no existe en la sede.' })
  @ApiConflictResponse({
    description: 'El crédito está cerrado o el abono supera el saldo.',
  })
  recordPayment(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('creditId', new ParseUUIDPipe()) creditId: string,
    @Body() dto: RecordCreditPaymentDto,
  ) {
    return this.credits.recordPayment(
      establishmentId,
      creditId,
      user.userId,
      dto,
    );
  }
}
