import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { AuthenticatedOnly } from '@/common/authz/authenticated-only.decorator';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { TenantGuard } from '@/common/guards/tenant.guard';
import { PlanCapabilityGuard } from '@/common/plans/plan-capability.guard';
import { RequiresCapability } from '@/common/plans/requires-capability.decorator';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { CreateNewsDto } from './dto/create-news.dto';
import { ListNewsQueryDto } from './dto/list-news-query.dto';
import { NewsService } from './news.service';
import type {
  NewsPageResponse,
  NewsResponse,
  PublicNewsPageResponse,
  PublicNewsResponse,
} from './news.types';

/**
 * Feed público de noticias.
 *
 * Lo consume la landing y el portal sin sesión, así que es `@Public()`: no lee
 * token ni exige membresía. La visibilidad la decide el servicio (noticia
 * activa, publicada, vigente y de sede activa) y la respuesta nunca incluye
 * `authorId`.
 */
@ApiTags('news', 'Portal web')
@Controller('public/news')
export class PublicNewsController {
  constructor(private readonly news: NewsService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'Listar las noticias públicas vigentes',
    description:
      'No requiere autenticación. Solo noticias activas, publicadas y vigentes: las generales y las de sedes activas. De la más reciente a la más antigua, paginado con `limit` y `cursor` (`items`, `nextCursor`, `hasMore`).',
  })
  @ApiOkResponse({ description: 'Página del feed público.' })
  list(@Query() query: ListNewsQueryDto): Promise<PublicNewsPageResponse> {
    return this.news.listPublic(query);
  }

  @Get(':id')
  @Public()
  @ApiOperation({
    summary: 'Consultar una noticia pública',
    description:
      'No requiere autenticación. Responde 404 tanto si la noticia no existe como si está inactiva, caducada o pertenece a una sede no activa: el motivo no se revela en una ruta anónima.',
  })
  @ApiOkResponse({ description: 'Noticia pública.' })
  @ApiNotFoundResponse({ description: 'No visible o inexistente.' })
  get(@Param('id', new ParseUUIDPipe()) id: string): Promise<PublicNewsResponse> {
    return this.news.getPublicById(id);
  }
}

/**
 * Noticias generales de la plataforma.
 *
 * Son las que no pertenecen a ninguna sede. Las lee cualquier usuario
 * autenticado (portal y app) y solo las publica el Maestro con `news:create`
 * de alcance plataforma; un dueño no puede publicar aquí aunque tenga la
 * capacidad de noticias en su plan, porque la noticia general no es de su sede.
 */
@ApiTags('news', 'Portal web', 'App móvil')
@ApiBearerAuth()
@Controller('news')
@UseGuards(AuthorizationGuard)
export class GeneralNewsController {
  constructor(private readonly news: NewsService) {}

  @Get()
  @AuthenticatedOnly()
  @ApiOperation({
    summary: 'Listar noticias generales',
    description:
      'Solo noticias sin sede, de la más reciente a la más antigua. Paginado con `limit` y `cursor` (`items`, `nextCursor`, `hasMore`).',
  })
  @ApiOkResponse({ description: 'Página de noticias generales.' })
  list(@Query() query: ListNewsQueryDto): Promise<NewsPageResponse> {
    return this.news.listGeneral(query);
  }

  @Post()
  @Authorize('news', 'create')
  @ApiOperation({
    summary: 'Publicar una noticia general (Maestro)',
    description:
      'Requiere `news:create` de plataforma. El título y el texto son obligatorios.',
  })
  @ApiCreatedResponse({ description: 'Noticia general creada.' })
  @ApiForbiddenResponse({ description: 'Sin permiso news:create de plataforma.' })
  create(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() dto: CreateNewsDto,
  ): Promise<NewsResponse> {
    return this.news.createGeneral(user.userId, dto);
  }
}

/**
 * Noticias de una sede.
 *
 * Leerlas exige membresía activa y `news:read`; publicarlas exige
 * `news:create` de alcance establishment **y** la capacidad `noticias.crear`
 * del plan de esa sede. El guard de capacidad responde 403 antes del
 * controlador y nunca compara el nombre del plan.
 */
@ApiTags('news', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/news')
@UseGuards(TenantGuard, AuthorizationGuard, PlanCapabilityGuard)
export class EstablishmentNewsController {
  constructor(private readonly news: NewsService) {}

  @Get()
  @Authorize('news', 'read')
  @ApiOperation({
    summary: 'Listar noticias de la sede',
    description:
      'Solo noticias de esta sede, de la más reciente a la más antigua. Paginado con `limit` y `cursor`.',
  })
  @ApiOkResponse({ description: 'Página de noticias de la sede.' })
  @ApiForbiddenResponse({ description: 'Sin membresía activa o sin news:read.' })
  @ApiNotFoundResponse({ description: 'La sede no existe.' })
  list(
    @Param('establishmentId') establishmentId: string,
    @Query() query: ListNewsQueryDto,
  ): Promise<NewsPageResponse> {
    return this.news.listForEstablishment(establishmentId, query);
  }

  @Post()
  @Authorize('news', 'create')
  @RequiresCapability('noticias.crear')
  @ApiOperation({
    summary: 'Publicar una noticia de la sede',
    description:
      'Requiere `news:create` de la sede y la capacidad `noticias.crear` en el plan contratado. Sin la capacidad responde 403 CAPABILITY_DENIED y no escribe nada.',
  })
  @ApiCreatedResponse({ description: 'Noticia de la sede creada.' })
  @ApiForbiddenResponse({
    description: 'Sin permiso, sin membresía activa o sin la capacidad noticias.crear.',
  })
  create(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Body() dto: CreateNewsDto,
  ): Promise<NewsResponse> {
    return this.news.createForEstablishment(user.userId, establishmentId, dto);
  }
}
