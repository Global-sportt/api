import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Public } from '@/common/decorators/public.decorator';
import { EventRegistrationPaymentsService } from './event-registration-payments.service';

const WEBHOOK_DESCRIPTION =
  'Confirmación servidor a servidor de DaviPay para cobros de inscripción a torneos. No usa JWT: la credencial es `x_signature`, validada contra el comercio configurado antes de tocar la base. Responde 200 también cuando la confirmación ya se procesó, porque la pasarela reintenta. Una referencia de reserva (`cp_…`) responde 404: cada concepto cierra solo sus propios cobros.';

/**
 * Confirmación de pago de una inscripción.
 *
 * Ruta propia para que el webhook de reservas siga ignorando las referencias de
 * inscripción (y al revés). La firma, la referencia, la moneda, el monto y la
 * idempotencia son las mismas del webhook vigente de `card-payments`.
 */
@ApiTags('eventos', 'payments')
@Controller('webhooks/davipay/eventos')
export class EventRegistrationWebhookController {
  constructor(private readonly payments: EventRegistrationPaymentsService) {}

  @Post()
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Confirmación de pago de una inscripción',
    description: WEBHOOK_DESCRIPTION,
  })
  @ApiOkResponse({ description: 'Confirmación aceptada (procesada o ya procesada).' })
  @ApiResponse({ status: 400, description: 'Firma inválida o payload inutilizable.' })
  @ApiResponse({ status: 404, description: 'La referencia no es un cobro de inscripción.' })
  @ApiResponse({ status: 409, description: 'La referencia o la transacción ya cerraron otro cobro.' })
  confirmPost(@Body() body: Record<string, unknown>) {
    return this.payments.handleConfirmation(body);
  }

  @Get()
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Confirmación de pago de una inscripción (GET)',
    description: WEBHOOK_DESCRIPTION,
  })
  @ApiOkResponse({ description: 'Confirmación aceptada (procesada o ya procesada).' })
  confirmGet(@Query() query: Record<string, unknown>) {
    return this.payments.handleConfirmation(query);
  }
}
