import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { TenantGuard } from '@/common/guards/tenant.guard';
import {
  CreatePromotionDto,
  UpdatePromotionDto,
} from './dto/promotion.dto';
import {
  PromotionsService,
  type PromotionResponse,
} from './promotions.service';

@ApiTags('promotions', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/promotions')
@UseGuards(TenantGuard, AuthorizationGuard)
export class PromotionsController {
  constructor(private readonly promotions: PromotionsService) {}

  @Get()
  @Authorize('price', 'read')
  @ApiOperation({ summary: 'Listar las promociones de la sede' })
  @ApiOkResponse({ description: 'Promociones de la sede.' })
  @ApiResponse({ status: 403, description: 'Sin permiso price:read.' })
  @ApiResponse({ status: 404, description: 'Establecimiento no encontrado.' })
  list(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
  ): Promise<PromotionResponse[]> {
    return this.promotions.list(establishmentId);
  }

  @Post()
  @Authorize('price', 'manage')
  @HttpCode(201)
  @ApiOperation({
    summary: 'Crear una promoción',
    description:
      'Solo se puede asociar un código de descuento existente de la misma sede; la cancha, si se indica, también debe ser de la sede.',
  })
  @ApiCreatedResponse({ description: 'Promoción creada.' })
  @ApiResponse({
    status: 400,
    description: 'Datos inválidos, cancha o código de otra sede.',
  })
  @ApiResponse({ status: 403, description: 'Sin permiso price:manage.' })
  @ApiResponse({ status: 409, description: 'Ya existe una promoción con ese nombre.' })
  create(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Body() dto: CreatePromotionDto,
  ): Promise<PromotionResponse> {
    return this.promotions.create(establishmentId, dto);
  }

  @Patch(':promotionId')
  @Authorize('price', 'manage')
  @ApiOperation({
    summary: 'Editar una promoción',
    description:
      'Aplica las mismas reglas que el alta: el código asociado debe seguir siendo de la misma sede. `null` desasocia cancha, código o fecha.',
  })
  @ApiOkResponse({ description: 'Promoción actualizada.' })
  @ApiResponse({ status: 400, description: 'Datos inválidos o de otra sede.' })
  @ApiResponse({ status: 403, description: 'Sin permiso price:manage.' })
  @ApiResponse({ status: 404, description: 'Promoción no encontrada.' })
  @ApiResponse({ status: 409, description: 'Ya existe una promoción con ese nombre.' })
  update(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('promotionId', new ParseUUIDPipe()) promotionId: string,
    @Body() dto: UpdatePromotionDto,
  ): Promise<PromotionResponse> {
    return this.promotions.update(establishmentId, promotionId, dto);
  }
}
