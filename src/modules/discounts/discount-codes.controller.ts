import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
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
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { TenantGuard } from '@/common/guards/tenant.guard';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { CreateDiscountCodeDto } from './dto/create-discount-code.dto';
import {
  DiscountCodesService,
  type DiscountCodeResponse,
  type PublicDiscountCodeResponse,
} from './discount-codes.service';

@ApiTags('discount-codes', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/discount-codes')
@UseGuards(TenantGuard, AuthorizationGuard)
export class DiscountCodesController {
  constructor(private readonly discountCodes: DiscountCodesService) {}

  @Post()
  @Authorize('price', 'manage')
  @HttpCode(201)
  @ApiOperation({
    summary: 'Crear un código de descuento de la sede',
    description:
      'Código único por sede, porcentaje entero mayor que 0 y hasta 100, con vigencia. El código es de un solo uso y lo consume la creación de la reserva.',
  })
  @ApiCreatedResponse({ description: 'Código creado.' })
  @ApiResponse({ status: 400, description: 'Datos inválidos.' })
  @ApiResponse({ status: 403, description: 'Sin permiso price:manage.' })
  @ApiResponse({ status: 409, description: 'El código ya existe en la sede.' })
  create(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() dto: CreateDiscountCodeDto,
  ): Promise<DiscountCodeResponse> {
    return this.discountCodes.create(establishmentId, user.userId, dto);
  }

  @Get()
  @Authorize('price', 'read')
  @ApiOperation({
    summary: 'Listar los códigos de descuento de la sede',
    description:
      'Incluye los usados y los desactivados: una reserva ya descontada debe poder explicarse.',
  })
  @ApiOkResponse({ description: 'Códigos de la sede.' })
  @ApiResponse({ status: 403, description: 'Sin permiso price:read.' })
  @ApiResponse({ status: 404, description: 'Establecimiento no encontrado.' })
  list(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
  ): Promise<DiscountCodeResponse[]> {
    return this.discountCodes.list(establishmentId);
  }

  @Post(':discountCodeId/deactivate')
  @Authorize('price', 'manage')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Cortar la vigencia de un código de descuento',
    description:
      'No borra el código ni el descuento ya aplicado a una reserva. Idempotente.',
  })
  @ApiOkResponse({ description: 'Código desactivado.' })
  @ApiResponse({ status: 403, description: 'Sin permiso price:manage.' })
  @ApiResponse({ status: 404, description: 'Código no encontrado en la sede.' })
  deactivate(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('discountCodeId', new ParseUUIDPipe()) discountCodeId: string,
  ): Promise<DiscountCodeResponse> {
    return this.discountCodes.deactivate(establishmentId, discountCodeId);
  }
}

@ApiTags('discount-codes', 'Portal web')
@Controller('public/establishments')
export class PublicDiscountCodesController {
  constructor(private readonly discountCodes: DiscountCodesService) {}

  @Public()
  @Get(':slug/discount-codes/:code')
  @ApiOperation({
    summary: 'Consultar la vigencia pública de un código de descuento',
    description:
      'Devuelve el porcentaje y la vigencia para que el frontend calcule la vista previa. Un código inexistente, vencido, desactivado, usado o de otra sede responde el mismo 404.',
  })
  @ApiOkResponse({ description: 'Código vigente de la sede.' })
  @ApiResponse({
    status: 404,
    description: 'Establecimiento o código no disponibles.',
  })
  preview(
    @Param('slug') slug: string,
    @Param('code') code: string,
  ): Promise<PublicDiscountCodeResponse> {
    return this.discountCodes.preview(slug, code);
  }
}
