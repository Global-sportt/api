import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@/common/decorators/public.decorator';
import { SubscriptionsService } from './subscriptions.service';
import type { PublicPlanCatalogView } from './subscriptions.types';

/**
 * Catálogo público de planes para el portal.
 *
 * Sin sesión: el comparador público y la vista del dueño piden el catálogo
 * antes de autenticar. Solo expone datos comerciales (nombre, precio, beneficio
 * y capacidad); nada de suscripciones, cobros ni datos de la sede.
 *
 * `checkout.supported` viaja en `false` porque el portal espera una URL
 * hospedada de suscripción y el contrato verificado de DaviPay no la ofrece:
 * el portal muestra el catálogo sin botón de pago en vez de simular un cobro.
 */
@ApiTags('plans', 'Portal web')
@Controller('public/plans')
export class PublicPlansController {
  constructor(private readonly subscriptions: SubscriptionsService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'Catálogo público de planes',
    description:
      'Precio mensual por plan, moneda, periodicidad y beneficios con su capacidad. No incluye datos de la sede ni de cobro; el portal no calcula importes.',
  })
  @ApiOkResponse({ description: 'Catálogo vigente.' })
  catalog(): Promise<PublicPlanCatalogView> {
    return this.subscriptions.publicCatalog();
  }
}
