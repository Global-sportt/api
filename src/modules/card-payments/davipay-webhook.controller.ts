import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Public } from '@/common/decorators/public.decorator';
import { CardPaymentConfirmationsService } from './card-payment-confirmations.service';

const WEBHOOK_DESCRIPTION =
  'Endpoint servidor a servidor de DaviPay. No usa JWT: la credencial es `x_signature`, que se valida contra la configuración antes de tocar la base. Responde 200 también cuando la confirmación ya se procesó, porque la pasarela reintenta.';

/**
 * Gateway confirmation endpoint.
 *
 * Public by design: the provider cannot send a bearer token. A bad or missing
 * signature is rejected with 400 and never reaches the domain. The provider
 * may call it with GET or POST, so both verbs are wired to the same handler.
 *
 * Delega en `CardPaymentConfirmationsService` para que la reserva confirmada
 * salga con sus recordatorios programados, no solo con el pago asentado.
 */
@ApiTags('payments')
@Controller('webhooks/davipay')
export class DavipayWebhookController {
  constructor(private readonly confirmations: CardPaymentConfirmationsService) {}

  @Post()
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirmación de pago de DaviPay', description: WEBHOOK_DESCRIPTION })
  @ApiOkResponse({ description: 'Confirmación aceptada (procesada o ya procesada).' })
  @ApiResponse({ status: 400, description: 'Firma inválida o payload inutilizable.' })
  @ApiResponse({ status: 404, description: 'La referencia no corresponde a un pago.' })
  confirmPost(@Body() body: Record<string, unknown>) {
    return this.confirmations.confirm(body);
  }

  @Get()
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Confirmación de pago de DaviPay (GET)',
    description: WEBHOOK_DESCRIPTION,
  })
  @ApiOkResponse({ description: 'Confirmación aceptada (procesada o ya procesada).' })
  confirmGet(@Query() query: Record<string, unknown>) {
    return this.confirmations.confirm(query);
  }
}
