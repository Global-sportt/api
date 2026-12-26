import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { AuthenticatedOnly } from '@/common/authz/authenticated-only.decorator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { requestMetadata } from '@/common/http/request-metadata';
import { IDEMPOTENCY_HEADER } from '@/common/http/idempotency-key';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { CreatedEstablishmentResponseDto } from '@/modules/establishments/dto/created-establishment-response.dto';
import { OwnerOnboardingDto } from './dto/owner-onboarding.dto';
import { OwnerOnboardingResponseDto } from './dto/owner-onboarding-response.dto';
import { PortalEstablishmentDto } from './dto/portal-establishment.dto';
import { OwnerOnboardingService } from './owner-onboarding.service';
import { PortalEstablishmentsService } from './portal-establishments.service';

/**
 * Onboarding del portal web.
 *
 * Son dos pasos independientes y ambos terminan con el actor como dueño de la
 * sede: `owner-onboarding` crea cuenta + primera sede en una sola transacción y
 * `establishments` agrega una sede nueva a una cuenta que ya existe.
 */
@ApiTags('portal', 'Portal web')
@Controller('portal')
export class PortalController {
  constructor(
    private readonly onboarding: OwnerOnboardingService,
    private readonly establishments: PortalEstablishmentsService,
  ) {}

  @Public()
  @Post('owner-onboarding')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(201)
  @ApiOperation({
    summary: 'Crear la cuenta del dueño y su primera sede',
    description:
      'Alta transaccional: usuario activo con grupo global player, sede, membresía owner activa y cancha principal. Cualquier error revierte todo el alta. La verificación del correo se envía después del commit.',
  })
  @ApiCreatedResponse({ type: OwnerOnboardingResponseDto })
  @ApiResponse({ status: 400, description: 'Datos inválidos.' })
  @ApiResponse({
    status: 409,
    description: 'Slug ocupado o cuenta ya existente (mensaje genérico).',
  })
  @ApiResponse({ status: 429, description: 'Demasiadas solicitudes.' })
  ownerOnboarding(
    @Body() dto: OwnerOnboardingDto,
    @Req() req: Request,
  ): Promise<OwnerOnboardingResponseDto> {
    return this.onboarding.onboardOwner(dto, requestMetadata(req));
  }

  @Post('establishments')
  @AuthenticatedOnly()
  @HttpCode(201)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Crear una sede nueva para el usuario autenticado',
    description:
      'Disponible para player, staff y dueños de otras sedes. El actor queda como owner solo de la sede nueva; el body no acepta ownerUserId (whitelist estricta).',
  })
  @ApiHeader({
    name: IDEMPOTENCY_HEADER,
    required: false,
    description:
      'Clave de hasta 200 caracteres para reintentar el alta de la misma sede.',
  })
  @ApiCreatedResponse({
    description:
      'Sede creada con membresía owner activa y cancha principal por defecto.',
    type: CreatedEstablishmentResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Datos inválidos u ownerUserId enviado.' })
  @ApiResponse({ status: 401, description: 'Sin token válido.' })
  @ApiConflictResponse({
    description:
      'Slug ocupado, clave de idempotencia reutilizada o límite de sede gratuita alcanzado (PLAN_LIMIT_REACHED).',
  })
  createEstablishment(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() dto: PortalEstablishmentDto,
    @Headers(IDEMPOTENCY_HEADER) idempotencyKey?: string,
  ) {
    return this.establishments.create(user.userId, dto, idempotencyKey);
  }
}
