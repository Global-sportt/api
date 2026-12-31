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
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { PresignMarketingBannerDto } from '@/modules/uploads/dto/presign-upload.dto';
import { UploadsService, type UploadTicket } from '@/modules/uploads/uploads.service';
import {
  CreateMarketingCampaignDto,
  PreviewMarketingAudienceDto,
  SendMarketingCampaignDto,
  UpdateMarketingCampaignDto,
} from './dto/marketing-campaign.dto';
import { MarketingService } from './marketing.service';
import type {
  MarketingAudiencePreview,
  MarketingCampaignResponse,
  MarketingSendResult,
} from './marketing.types';

/**
 * Marketing del Maestro (`marketing:manage`, solo plataforma).
 *
 * La vista define la plantilla de la campaña (título, mensaje y banner), elige
 * la audiencia (todos los clientes, una ciudad o un rango de edad) y la envía
 * por WhatsApp con la plantilla aprobada.
 */
@ApiTags('marketing', 'Portal web')
@ApiBearerAuth()
@Controller('admin/marketing')
@Authorize('marketing', 'manage')
@UseGuards(AuthorizationGuard)
export class MarketingController {
  constructor(
    private readonly marketing: MarketingService,
    private readonly uploads: UploadsService,
  ) {}

  @Get('campaigns')
  @ApiOperation({ summary: 'Listar las campañas de Marketing' })
  @ApiOkResponse({ description: 'Campañas de la más reciente a la más antigua.' })
  @ApiForbiddenResponse({ description: 'Sin permiso marketing:manage.' })
  list(): Promise<MarketingCampaignResponse[]> {
    return this.marketing.list();
  }

  @Get('campaigns/:campaignId')
  @ApiOperation({ summary: 'Detalle de una campaña de Marketing' })
  @ApiOkResponse({ description: 'Campaña con su estado y resultado del envío.' })
  @ApiForbiddenResponse({ description: 'Sin permiso marketing:manage.' })
  @ApiNotFoundResponse({ description: 'La campaña no existe.' })
  get(
    @Param('campaignId', new ParseUUIDPipe()) campaignId: string,
  ): Promise<MarketingCampaignResponse> {
    return this.marketing.get(campaignId);
  }

  @Post('campaigns')
  @HttpCode(201)
  @ApiOperation({
    summary: 'Definir la plantilla de una campaña de Marketing',
    description:
      'Guarda en borrador el título, el mensaje y el banner que se enviarán con la plantilla aprobada de WhatsApp.',
  })
  @ApiCreatedResponse({ description: 'Campaña en borrador.' })
  @ApiResponse({ status: 400, description: 'Título, mensaje o banner inválidos.' })
  @ApiForbiddenResponse({ description: 'Sin permiso marketing:manage.' })
  create(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() dto: CreateMarketingCampaignDto,
  ): Promise<MarketingCampaignResponse> {
    return this.marketing.create(user.userId, dto);
  }

  @Patch('campaigns/:campaignId')
  @ApiOperation({ summary: 'Editar una campaña en borrador' })
  @ApiOkResponse({ description: 'Campaña actualizada.' })
  @ApiResponse({ status: 409, description: 'La campaña ya se envió o está en envío.' })
  @ApiForbiddenResponse({ description: 'Sin permiso marketing:manage.' })
  @ApiNotFoundResponse({ description: 'La campaña no existe.' })
  update(
    @Param('campaignId', new ParseUUIDPipe()) campaignId: string,
    @Body() dto: UpdateMarketingCampaignDto,
  ): Promise<MarketingCampaignResponse> {
    return this.marketing.update(campaignId, dto);
  }

  @Post('campaigns/:campaignId/send')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Enviar la campaña por WhatsApp a los clientes registrados',
    description:
      'Envía el banner, el título y el mensaje con la plantilla aprobada. La audiencia del cuerpo es opcional: si viene, se guarda en la campaña y manda para este envío; si se omite, se usa la guardada. Sin ciudad ni edades llega a todos los clientes con celular; `cityCode` (DIVIPOLA) acota a la ciudad; `minAge` y `maxAge` acotan el rango de edad y se combinan con la ciudad. Un envío no se repite.',
  })
  @ApiOkResponse({ description: 'Resultado del envío.' })
  @ApiResponse({
    status: 400,
    description: 'Audiencia inválida (ciudad inexistente o rango de edad imposible).',
  })
  @ApiResponse({ status: 409, description: 'La campaña ya se envió o está en envío.' })
  @ApiResponse({
    status: 503,
    description: 'WhatsApp o la plantilla de Marketing no están configurados.',
  })
  @ApiForbiddenResponse({ description: 'Sin permiso marketing:manage.' })
  @ApiNotFoundResponse({ description: 'La campaña no existe.' })
  send(
    @Param('campaignId', new ParseUUIDPipe()) campaignId: string,
    @Body() dto: SendMarketingCampaignDto,
  ): Promise<MarketingSendResult> {
    return this.marketing.send(campaignId, dto);
  }

  @Post('campaigns/:campaignId/resume')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Reanudar un envío de Marketing interrumpido',
    description:
      'Continúa una campaña que quedó en `sending` porque el proceso se interrumpió: despacha solo los destinatarios pendientes; los ya entregados no se repiten y las entregas que quedaron en vuelo se cierran como fallidas.',
  })
  @ApiOkResponse({ description: 'Resultado del envío reanudado.' })
  @ApiResponse({
    status: 409,
    description:
      'La campaña no tiene un envío en curso o hay otro despacho con la concesión vigente.',
  })
  @ApiResponse({
    status: 503,
    description: 'WhatsApp o la plantilla de Marketing no están configurados.',
  })
  @ApiForbiddenResponse({ description: 'Sin permiso marketing:manage.' })
  @ApiNotFoundResponse({ description: 'La campaña no existe.' })
  resume(
    @Param('campaignId', new ParseUUIDPipe()) campaignId: string,
  ): Promise<MarketingSendResult> {
    return this.marketing.resume(campaignId);
  }

  @Post('audience/preview')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Medir la audiencia de Marketing',
    description:
      'Cuenta cuántos clientes recibirían una campaña con la audiencia indicada (todos, una ciudad, un rango de edad o la combinación), con los mismos filtros y el mismo tope que el envío. El cuerpo es opcional: sin audiencia cuenta a todos los clientes registrados con celular.',
  })
  @ApiOkResponse({ description: 'Clientes que recibirían la campaña.' })
  @ApiResponse({
    status: 400,
    description: 'Audiencia inválida (ciudad inexistente o rango de edad imposible).',
  })
  @ApiForbiddenResponse({ description: 'Sin permiso marketing:manage.' })
  previewAudience(
    @Body() dto: PreviewMarketingAudienceDto,
  ): Promise<MarketingAudiencePreview> {
    return this.marketing.preview(dto);
  }

  @Post('uploads/banner')
  @HttpCode(201)
  @ApiOperation({
    summary: 'Firmar la carga del banner de una campaña',
    description:
      'Devuelve una URL PUT de vida corta; el banner queda bajo `marketing/banners/`.',
  })
  @ApiCreatedResponse({ description: 'URL firmada de carga.' })
  @ApiResponse({ status: 400, description: 'Tipo o tamaño no permitido.' })
  @ApiResponse({
    status: 503,
    description: 'El almacenamiento de imágenes no está configurado.',
  })
  presignBanner(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() dto: PresignMarketingBannerDto,
  ): Promise<UploadTicket> {
    return this.uploads.presignMarketingBanner(user.userId, dto);
  }
}
