import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Public } from '@/common/decorators/public.decorator';
import { SubscriptionsService } from './subscriptions.service';

const WEBHOOK_DESCRIPTION =
  'Confirmación servidor a servidor de DaviPay para cobros de suscripción. No usa JWT: la credencial es `x_signature`, validada antes de tocar la base. Responde 200 también cuando la confirmación ya se procesó, porque la pasarela reintenta; `pending` no pausa la suscripción y un rechazo definitivo la pausa.';

/**
 * Subscription confirmations use their own path so the card-payment webhook
 * keeps ignoring subscription references (and vice versa). The signature and
 * parsing are the same verified DaviPay contract.
 */
@ApiTags('subscriptions')
@Controller('webhooks/davipay/subscriptions')
export class SubscriptionWebhookController {
  constructor(private readonly subscriptions: SubscriptionsService) {}

  @Post()
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Confirmación de pago de una suscripción',
    description: WEBHOOK_DESCRIPTION,
  })
  @ApiOkResponse({ description: 'Confirmación aceptada (procesada o ya procesada).' })
  @ApiResponse({ status: 400, description: 'Firma inválida o payload inutilizable.' })
  @ApiResponse({ status: 404, description: 'La referencia no corresponde a un cobro.' })
  confirmPost(@Body() body: Record<string, unknown>) {
    return this.subscriptions.handleConfirmation(body);
  }

  @Get()
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Confirmación de pago de una suscripción (GET)',
    description: WEBHOOK_DESCRIPTION,
  })
  @ApiOkResponse({ description: 'Confirmación aceptada (procesada o ya procesada).' })
  confirmGet(@Query() query: Record<string, unknown>) {
    return this.subscriptions.handleConfirmation(query);
  }
}
