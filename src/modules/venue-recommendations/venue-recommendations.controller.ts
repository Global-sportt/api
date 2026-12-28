import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { AuthenticatedOnly } from '@/common/authz/authenticated-only.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { ListMyVenuesQueryDto } from './dto/list-my-venues-query.dto';
import { MyVenueFeedDto } from './dto/my-venue-feed.dto';
import { VenueRecommendationsService } from './venue-recommendations.service';
import type { MyVenueFeed } from './venue-recommendations.types';

/**
 * Sedes recomendadas para el usuario autenticado.
 *
 * Ruta de la app móvil (`App móvil`), donde el cliente busca sede antes de
 * reservar. Es de autoservicio (`@AuthenticatedOnly`): no lleva permiso de
 * catálogo porque el alcance es siempre el propio usuario —su ubicación y la
 * ciudad de registro de su perfil, nunca datos de terceros.
 */
@ApiTags('establishments', 'App móvil')
@ApiBearerAuth()
@Controller('me/venues')
@UseGuards(AuthorizationGuard)
export class VenueRecommendationsController {
  constructor(private readonly recommendations: VenueRecommendationsService) {}

  @Get()
  @AuthenticatedOnly()
  @ApiOperation({
    summary: 'Listar las sedes recomendadas para mí (app móvil)',
    description:
      'Devuelve las sedes activas ordenadas de la mejor a la peor calificada, con las sedes sin reseñas al final. Si se envía `latitude` y `longitude` (siempre juntas), entran las sedes dentro de `radiusKm` (25 km por defecto, 200 como máximo) y `scope` vale `nearby`; si no hay ninguna tan cerca, o si no se comparte la ubicación, entran las sedes de la ciudad de registro del perfil (`scope: city`); sin ciudad registrada, o si no tiene sedes activas, entran todas (`scope: all`). Cada item tiene la misma forma que publica el catálogo público, con `distanceKm` cuando hay ubicación y el promedio vigente de estrellas.',
  })
  @ApiOkResponse({
    type: MyVenueFeedDto,
    description:
      'Sedes recomendadas del usuario, de la mejor a la peor calificada.',
  })
  @ApiBadRequestResponse({
    description:
      'Parámetros inválidos: `latitude` y `longitude` deben viajar juntas, `radiusKm` entre 1 y 200 y `pageSize` entre 1 y 48.',
  })
  list(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Query() query: ListMyVenuesQueryDto,
  ): Promise<MyVenueFeed> {
    return this.recommendations.listForUser(user.userId, query);
  }
}
