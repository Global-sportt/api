import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthenticatedOnly } from '@/common/authz/authenticated-only.decorator';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { AppError } from '@/common/errors/app-error';
import { TenantGuard } from '@/common/guards/tenant.guard';
import { IDEMPOTENCY_HEADER } from '@/common/http/idempotency-key';
import type {
  AuthenticatedPrincipal,
  TenantRequestContext,
} from '@/common/types/express';
import { AddMembershipDto } from './dto/add-membership.dto';
import { CreateEstablishmentDto } from './dto/create-establishment.dto';
import { CreateMyEstablishmentDto } from './dto/create-my-establishment.dto';
import {
  EstablishmentResponseDto,
  PublicCatalogFiltersResponseDto,
  PublicVenueDetailDto,
  PublicVenuePageDto,
} from './dto/establishment-response.dto';
import {
  ListPublicEstablishmentsQueryDto,
  PublicEstablishmentQueryDto,
} from './dto/public-establishments-query.dto';
import { UpdateEstablishmentDto } from './dto/update-establishment.dto';
import { UpdateEstablishmentStatusDto } from './dto/update-establishment-status.dto';
import { UpdateMembershipDto } from './dto/update-membership.dto';
import { UpdateTransferKeyDto } from './dto/update-transfer-key.dto';
import { CREATE_MY_ESTABLISHMENT_EXAMPLE } from '@/docs/swagger-examples';
import {
  type PublicCatalogFilters,
  type PublicVenueDetail,
  type PublicVenuePage,
  EstablishmentsCatalogService,
} from './establishments-catalog.service';
import { EstablishmentLocationService } from './establishment-location.service';
import { withLocation } from './establishment-location-response';
import { EstablishmentsService } from './establishments.service';
import {
  MembershipUserStatusResponseDto,
  UpdateUserStatusDto,
} from '../users/dto/update-user-status.dto';
import { UserStatusService } from '../users/user-status.service';

@ApiTags('establishments', 'Portal web')
@ApiBearerAuth()
@Controller('admin/establishments')
@UseGuards(AuthorizationGuard)
export class AdminEstablishmentsController {
  constructor(
    private readonly establishments: EstablishmentsService,
    private readonly location: EstablishmentLocationService,
  ) {}

  @Post()
  @Authorize('establishment', 'create')
  @HttpCode(201)
  @ApiOperation({
    summary: 'Crear un establecimiento con su primer owner activo',
  })
  @ApiCreatedResponse({
    description: 'Establecimiento creado con cancha principal por defecto',
  })
  @ApiConflictResponse({
    description:
      'Slug ocupado o límite de sede gratuita de la cuenta alcanzado (PLAN_LIMIT_REACHED).',
  })
  async create(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() dto: CreateEstablishmentDto,
  ) {
    // The write is authoritative: its errors are the caller's. The location is
    // enrichment and its failure only costs the coordinates.
    const created = await this.establishments.create(user.userId, dto);
    return withLocation(created, await this.location.trySync(created.id));
  }

  @Get()
  @Authorize('establishment', 'read')
  @ApiOperation({ summary: 'Listar establecimientos (plataforma)' })
  @ApiOkResponse({ description: 'Listado de establecimientos' })
  list() {
    return this.establishments.list();
  }

  @Patch(':id/status')
  @Authorize('establishment', 'suspend')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Suspender o reactivar un establecimiento (plataforma)',
    description:
      'Solo platform-admin. Transiciones permitidas: active -> suspended y suspended -> active. Repetir el estado actual responde 200 sin escribir; cualquier otra transición responde 409 INVALID_STATE. La suspensión no borra canchas, horarios ni reservas.',
  })
  @ApiOkResponse({ description: 'Establecimiento con su estado actualizado' })
  @ApiResponse({ status: 400, description: 'status inválido o ausente.' })
  @ApiResponse({
    status: 403,
    description: 'Sin permiso establishment:suspend.',
  })
  @ApiResponse({ status: 404, description: 'Establecimiento no encontrado.' })
  @ApiResponse({
    status: 409,
    description: 'Transición de estado no permitida.',
  })
  changeStatus(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() dto: UpdateEstablishmentStatusDto,
  ) {
    return this.establishments.changeStatus(user.userId, id, dto.status);
  }
}

@ApiTags('establishments', 'Portal web')
@ApiBearerAuth()
@Controller('me/establishments')
export class MyEstablishmentsController {
  constructor(
    private readonly establishments: EstablishmentsService,
    private readonly location: EstablishmentLocationService,
  ) {}

  /**
   * `/me` is global context: authentication is enough, no Cerbos check and no
   * `TenantGuard` (there is no tenant param). The response is always scoped to
   * the authenticated user.
   */
  @Get()
  @AuthenticatedOnly()
  @ApiOperation({ summary: 'Listar mis establecimientos y mis membresías' })
  @ApiOkResponse({ description: 'Membresías del usuario autenticado' })
  listMine(@CurrentUser() user: AuthenticatedPrincipal) {
    return this.establishments.listMine(user.userId);
  }

  @Post()
  @AuthenticatedOnly()
  @HttpCode(201)
  @ApiOperation({
    summary: 'Crear un establecimiento propio (onboarding del portal)',
    description:
      'El usuario autenticado queda como owner activo. El alta incluye la llave de transferencias (transferKey), que se usa como método de pago transferencia en las reservas. Una misma Idempotency-Key y los mismos datos devuelven el resultado original.',
  })
  @ApiBody({
    type: CreateMyEstablishmentDto,
    description:
      'Alta de sede del owner autenticado; `ownerUserId` no se envía, se toma de la sesión.',
    examples: {
      alta: {
        summary: 'Alta con llave de transferencias',
        value: CREATE_MY_ESTABLISHMENT_EXAMPLE,
      },
    },
  })
  @ApiHeader({
    name: IDEMPOTENCY_HEADER,
    required: false,
    description: 'Clave de hasta 200 caracteres para reintentar un alta de la misma cuenta.',
  })
  @ApiCreatedResponse({
    description: 'Establecimiento creado con cancha principal o resultado del alta original.',
  })
  @ApiConflictResponse({
    description:
      'La clave ya se usó con otros datos, el slug ya está ocupado o la cuenta agotó su sede gratuita (PLAN_LIMIT_REACHED).',
  })
  async createMine(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() dto: CreateMyEstablishmentDto,
    @Headers(IDEMPOTENCY_HEADER) idempotencyKey?: string,
  ) {
    const created = await this.establishments.create(
      user.userId,
      { ...dto, ownerUserId: user.userId },
      idempotencyKey,
    );
    return withLocation(created, await this.location.trySync(created.id));
  }
}

@ApiTags('establishments', 'Portal web')
@ApiBearerAuth()
@Controller('establishments')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentsController {
  constructor(
    private readonly establishments: EstablishmentsService,
    private readonly location: EstablishmentLocationService,
  ) {}

  @Get(':id')
  @Authorize('establishment', 'read')
  @ApiOperation({ summary: 'Consultar un establecimiento del tenant' })
  @ApiOkResponse({
    type: EstablishmentResponseDto,
    description: 'Establecimiento',
  })
  getById(@Param('id') id: string) {
    return this.establishments.getById(id);
  }

  @Patch(':id')
  @Authorize('establishment', 'update')
  @ApiOperation({
    summary: 'Actualizar el perfil de un establecimiento del tenant',
    description:
      'Actualización parcial del nombre, zona horaria, moneda, datos de contacto y políticas. Al menos un campo; el body vacío responde 400. Si cambian la dirección o la ciudad, se geocodifica una vez y se devuelven ciudad y coordenadas; un fallo del proveedor no falla la edición.',
  })
  @ApiOkResponse({
    type: EstablishmentResponseDto,
    description: 'Establecimiento actualizado',
  })
  @ApiResponse({ status: 400, description: 'Datos inválidos o body vacío.' })
  @ApiResponse({ status: 403, description: 'Sin permiso establishment:update.' })
  @ApiResponse({ status: 404, description: 'Establecimiento no encontrado.' })
  async update(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() dto: UpdateEstablishmentDto,
  ) {
    const updated = await this.establishments.update(user.userId, id, dto);
    return withLocation(updated, await this.location.trySync(updated.id));
  }

  @Put(':id/transfer-key')
  @Authorize('establishment', 'transfer-key')
  @ApiOperation({
    summary: 'Rotar o limpiar la llave de transferencias',
    description:
      'Permiso propio, separado del perfil: un owner con establishment:update no puede rotar la llave si no tiene establishment:transfer-key. null o vacío la limpian; el body vacío responde 400. El evento queda auditado con actor y alcance, nunca con el valor de la llave.',
  })
  @ApiOkResponse({
    type: EstablishmentResponseDto,
    description: 'Establecimiento con la llave actualizada',
  })
  @ApiResponse({ status: 400, description: 'Llave inválida o body vacío.' })
  @ApiResponse({
    status: 403,
    description: 'Sin permiso establishment:transfer-key.',
  })
  @ApiResponse({ status: 404, description: 'Establecimiento no encontrado.' })
  rotateTransferKey(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() dto: UpdateTransferKeyDto,
  ) {
    return this.establishments.rotateTransferKey(
      user.userId,
      id,
      dto.transferKey,
    );
  }
}

@ApiTags('establishments', 'Portal web')
@Controller('public/establishments')
export class PublicEstablishmentsController {
  constructor(private readonly catalog: EstablishmentsCatalogService) {}

  /**
   * Anonymous catalogue. Only active establishments; inactive venues and
   * spaces never appear. `city` and `sport` filter the page and the whole
   * result is ordered by stars (best first), then city, then distance when
   * the client sends a point.
   */
  @Public()
  @Get()
  @ApiOperation({
    summary: 'Catálogo público de sedes activas',
    description:
      'No requiere autenticación. Solo sedes activas, con filtros de ciudad y deporte paginados. Cada sede publica `ratingAverage` (promedio de estrellas con un decimal; `null` sin reseñas) y `ratingCount`. El orden recomienda primero las sedes con mejor promedio y deja al final las que aún no tienen reseñas; a igualdad de promedio ordena por ciudad y, si se envían latitude y longitude, de la más cercana a la más lejana (sin coordenadas no se calcula ninguna distancia).',
  })
  @ApiOkResponse({
    type: PublicVenuePageDto,
    description: 'Página del catálogo',
  })
  @ApiResponse({
    status: 400,
    description: 'Filtros inválidos o solo una de las dos coordenadas.',
  })
  listPublic(
    @Query() query: ListPublicEstablishmentsQueryDto,
  ): Promise<PublicVenuePage> {
    return this.catalog.listPublic(query);
  }

  /**
   * Page filters: distinct cities and sports of the active venues only.
   * Declared before `:slug` so Nest does not treat `filters` as a slug.
   */
  @Public()
  @Get('filters')
  @ApiOperation({
    summary: 'Opciones de filtro del catálogo público',
    description:
      'Ciudades y deportes distintos de las sedes activas, con su conteo. No incluye sedes inactivas.',
  })
  @ApiOkResponse({ type: PublicCatalogFiltersResponseDto })
  listFilters(): Promise<PublicCatalogFilters> {
    return this.catalog.listPublicFilters();
  }

  /**
   * Anonymous profile. `@Public()` skips authentication; the service only
   * returns active establishments and treats every other case as 404.
   */
  @Public()
  @Get(':slug')
  @ApiOperation({
    summary: 'Consultar el perfil público de un establecimiento',
    description:
      'No requiere autenticación. Solo devuelve establecimientos activos; un slug inexistente o inactivo responde 404. Incluye branding, fotos y horarios de canchas activas y, si se envían latitude y longitude, la distancia.',
  })
  @ApiOkResponse({
    type: PublicVenueDetailDto,
    description: 'Perfil público del establecimiento',
  })
  @ApiResponse({
    status: 404,
    description: 'Establecimiento no encontrado o no disponible.',
  })
  getBySlug(
    @Param('slug') slug: string,
    @Query() query: PublicEstablishmentQueryDto,
  ): Promise<PublicVenueDetail> {
    return this.catalog.getPublicProfile(slug, query);
  }
}

@ApiTags('establishments', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/memberships')
@UseGuards(TenantGuard, AuthorizationGuard)
export class MembershipsController {
  constructor(
    private readonly establishments: EstablishmentsService,
    private readonly userStatus: UserStatusService,
  ) {}

  @Get()
  @Authorize('membership', 'read')
  @ApiOperation({ summary: 'Listar membresías del establecimiento' })
  @ApiOkResponse({ description: 'Membresías' })
  list(@Param('establishmentId') establishmentId: string) {
    return this.establishments.listMemberships(establishmentId);
  }

  @Post()
  @Authorize('membership', 'manage')
  @HttpCode(201)
  @ApiOperation({ summary: 'Agregar o reactivar una membresía' })
  @ApiCreatedResponse({ description: 'Membresía creada o reactivada' })
  add(
    @Req() request: Request,
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Body() dto: AddMembershipDto,
  ) {
    return this.establishments.addMembership(
      tenantOf(request),
      user.userId,
      establishmentId,
      dto,
    );
  }

  @Patch(':membershipId')
  @Authorize('membership', 'manage')
  @ApiOperation({ summary: 'Cambiar estado o grupo de una membresía' })
  @ApiOkResponse({ description: 'Membresía actualizada' })
  update(
    @Req() request: Request,
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('membershipId') membershipId: string,
    @Body() dto: UpdateMembershipDto,
  ) {
    return this.establishments.updateMembership(
      tenantOf(request),
      user.userId,
      establishmentId,
      membershipId,
      dto,
    );
  }

  @Patch(':membershipId/user-status')
  @AuthenticatedOnly()
  @ApiOperation({
    summary: 'Bloquear o reactivar la cuenta de una membresía',
    description:
      'Autorización de objeto en el servicio: exige user:block y que el objetivo sea staff activo y no owner en ninguna sede. El guard solo valida identidad y tenant; la decisión con los atributos del objetivo la hace el PDP. Suspender revoca las sesiones y refresh tokens del usuario. Repetir el estado actual responde 200 sin escribir.',
  })
  @ApiOkResponse({
    type: MembershipUserStatusResponseDto,
    description: 'Membresía y estado de la cuenta',
  })
  @ApiResponse({ status: 400, description: 'status inválido o ausente.' })
  @ApiResponse({ status: 403, description: 'Sin permiso user:block o fuera de alcance.' })
  @ApiResponse({ status: 404, description: 'Membresía no encontrada en la sede.' })
  @ApiResponse({ status: 409, description: 'Transición de estado no permitida.' })
  changeUserStatus(
    @Req() request: Request,
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('membershipId') membershipId: string,
    @Body() dto: UpdateUserStatusDto,
  ) {
    return this.userStatus.changeMemberUserStatus(
      tenantOf(request),
      user.userId,
      establishmentId,
      membershipId,
      dto.status,
    );
  }

  @Delete(':membershipId')
  @Authorize('membership', 'manage')
  @HttpCode(200)
  @ApiOperation({ summary: 'Retirar una membresía (soft delete)' })
  @ApiOkResponse({ description: 'Membresía retirada' })
  remove(
    @Req() request: Request,
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('membershipId') membershipId: string,
  ) {
    return this.establishments.removeMembership(
      tenantOf(request),
      user.userId,
      establishmentId,
      membershipId,
    );
  }
}

function tenantOf(request: Request): TenantRequestContext {
  if (!request.tenant) {
    throw new AppError(
      500,
      'INTERNAL_ERROR',
      'El contexto de tenant no está disponible.',
    );
  }

  return request.tenant;
}
