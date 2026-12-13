import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@/common/decorators/public.decorator';
import { SubscriptionsService } from './subscriptions.service';
import type { PublicPlanCatalogView } from './subscriptions.types';

/**
 * Catálogo comercial anónimo para el sitio (m3af).
 *
 * Sin sesión y sin datos internos: publica la oferta activa (los planes del
 * catálogo comercial presentes en la base), sus precios por periodicidad y sus
 * prestaciones públicas. No expone `tier`, `limits`, establecimientos,
 * suscripciones ni cobros, y no abre ninguna otra ruta: las privadas siguen
 * detrás de su guard.
 */
@ApiTags('plans', 'Portal web')
@Controller('public/plans')
export class PublicPlansController {
  constructor(private readonly subscriptions: SubscriptionsService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'Catálogo comercial público de planes',
    description:
      'Anónimo. Misma forma que `GET /subscriptions/plans` en lo público: `currency`, `periodicities` y `plans[{ id, name, prices, benefits }]`. `prices` va por periodicidad (mensual, trimestral, anual) en la unidad mínima de la moneda, como string, y es `null` en el plan Free. `benefits` son las prestaciones públicas del plan (capacidad + texto visible). No incluye `tier`, `limits` ni datos de la sede.',
  })
  @ApiOkResponse({
    description:
      'Catálogo vigente: oferta activa con precios y prestaciones públicas.',
  })
  catalog(): Promise<PublicPlanCatalogView> {
    return this.subscriptions.publicCatalog();
  }
}
