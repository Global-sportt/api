import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { AuthenticatedOnly } from '@/common/authz/authenticated-only.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { ListVenueReviewsQueryDto } from './dto/list-venue-reviews-query.dto';
import { SaveVenueReviewDto } from './dto/save-venue-review.dto';
import { VenueReviewsService } from './venue-reviews.service';
import { VenueReviewsWriteService } from './venue-reviews-write.service';
import type {
  MyVenueReviewResponse,
  VenueReviewPage,
} from './venue-reviews.types';

/**
 * Reseñas públicas de una sede.
 *
 * Se leen sin sesión, igual que la ficha pública: solo para sedes activas y
 * sin exponer quién escribió cada reseña (`authorName` es un nombre
 * presentable, nunca el identificador ni el correo). Cada página trae el
 * promedio de estrellas vigente de la sede.
 */
@ApiTags('reviews', 'Portal web', 'App móvil')
@Controller('public/establishments/:slug/reviews')
export class PublicVenueReviewsController {
  constructor(private readonly reviews: VenueReviewsService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'Listar las reseñas públicas de una sede',
    description:
      'No requiere autenticación. Solo reseñas de sedes activas; una sede inexistente o inactiva responde 404. De la más reciente a la más antigua, paginado con `limit` y `cursor` (`items`, `nextCursor`, `hasMore`). Incluye `ratingAverage` (promedio con un decimal; `null` sin reseñas) y `ratingCount`.',
  })
  @ApiOkResponse({ description: 'Página de reseñas con el promedio de estrellas.' })
  @ApiNotFoundResponse({ description: 'La sede no existe o no está disponible.' })
  list(
    @Param('slug') slug: string,
    @Query() query: ListVenueReviewsQueryDto,
  ): Promise<VenueReviewPage> {
    return this.reviews.listPublicBySlug(slug, query);
  }
}

/**
 * Calificación y reseña propia.
 *
 * Rutas de autoservicio: basta un access token válido (`@AuthenticatedOnly`),
 * sin permiso de catálogo, porque el alcance es siempre la propia reseña. La
 * elegibilidad la decide el servicio: hace falta una reserva completada en la
 * sede, y aun así la respuesta nunca revela el estado de reservas de terceros.
 */
@ApiTags('reviews', 'Portal web', 'App móvil')
@ApiBearerAuth()
@Controller('me/establishments/:establishmentId/review')
@UseGuards(AuthorizationGuard)
export class MyVenueReviewController {
  constructor(
    private readonly reviews: VenueReviewsService,
    private readonly write: VenueReviewsWriteService,
  ) {}

  @Get()
  @AuthenticatedOnly()
  @ApiOperation({
    summary: 'Consultar mi reseña de la sede',
    description:
      'Devuelve `review` (o `null` si aún no ha calificado), `canReview` (verdadero con al menos una reserva completada en la sede) y el promedio vigente de la sede.',
  })
  @ApiOkResponse({ description: 'Reseña propia y estado de calificación.' })
  @ApiNotFoundResponse({ description: 'La sede no existe o no está disponible.' })
  get(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
  ): Promise<MyVenueReviewResponse> {
    return this.reviews.getMyReview(user.userId, establishmentId);
  }

  @Put()
  @AuthenticatedOnly()
  @ApiOperation({
    summary: 'Calificar y reseñar la sede',
    description:
      'Una sola reseña por persona y sede: guardar de nuevo actualiza la misma reseña y recalcula el promedio. `rating` es obligatorio (entero 1–5) y `comment` es opcional (máx. 1000 caracteres). Exige una reserva completada en la sede; sin ella responde 403 `REVIEW_NOT_ELIGIBLE` y no escribe nada.',
  })
  @ApiOkResponse({ description: 'Reseña guardada y promedio actualizado.' })
  @ApiForbiddenResponse({
    description: 'Sin reserva completada en la sede (REVIEW_NOT_ELIGIBLE).',
  })
  @ApiNotFoundResponse({ description: 'La sede no existe o no está disponible.' })
  save(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Body() dto: SaveVenueReviewDto,
  ): Promise<MyVenueReviewResponse> {
    return this.write.save(user.userId, establishmentId, dto);
  }
}
