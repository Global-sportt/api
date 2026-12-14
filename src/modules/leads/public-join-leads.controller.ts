import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public } from '@/common/decorators/public.decorator';
import { requestMetadata } from '@/common/http/request-metadata';
import {
  JoinLeadAcceptedDto,
  JoinLeadDto,
} from './dto/join-lead.dto';
import {
  JOIN_LEAD_ACCEPTED_MESSAGE,
  JoinLeadsService,
} from './join-leads.service';

@ApiTags('leads', 'Portal web')
@Controller('public/join-leads')
export class PublicJoinLeadsController {
  constructor(private readonly leads: JoinLeadsService) {}

  @Public()
  @Post()
  @HttpCode(202)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Registrar una sede interesada desde el formulario público',
    description:
      'No requiere autenticación. El cuerpo es el que envía el sitio en `/unete` (businessName, city, sports, contactName, contactEmail, contactPhone, consent, consentVersion, source). La solicitud se notifica al buzón de negocio configurado en el servidor (`LEADS_NOTIFY_TO`); si esa configuración o el transporte de correo faltan, responde 503 en vez de confirmar una entrega que no ocurrió.',
  })
  @ApiResponse({
    status: 202,
    type: JoinLeadAcceptedDto,
    description: 'Solicitud aceptada y notificada al buzón de negocio.',
  })
  @ApiResponse({
    status: 400,
    description:
      'Datos inválidos (`VALIDATION_ERROR`) o versión de consentimiento no vigente (`CONSENT_VERSION_UNSUPPORTED`).',
  })
  @ApiResponse({
    status: 429,
    description: 'Límite de 5 envíos por minuto por IP.',
  })
  @ApiResponse({
    status: 503,
    description:
      '`LEAD_NOTIFICATIONS_NOT_CONFIGURED` o `LEAD_NOTIFICATION_FAILED`: nada se envió, el sitio muestra el error y ofrece los canales de contacto.',
  })
  async create(
    @Body() dto: JoinLeadDto,
    @Req() req: Request,
  ): Promise<JoinLeadAcceptedDto> {
    await this.leads.submit(dto, requestMetadata(req));
    return { message: JOIN_LEAD_ACCEPTED_MESSAGE };
  }
}
