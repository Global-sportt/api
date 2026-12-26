import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Query,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { SubscriptionConsentType } from '@prisma/client';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { TenantGuard } from '@/common/guards/tenant.guard';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { AttachPaymentMethodDto } from './dto/attach-payment-method.dto';
import { ConfirmUpgradeDto } from './dto/confirm-upgrade.dto';
import { DowngradeDto } from './dto/downgrade.dto';
import { GrantConsentDto } from './dto/grant-consent.dto';
import { StartSubscriptionDto } from './dto/start-subscription.dto';
import { UpgradeQuoteDto } from './dto/upgrade-quote.dto';
import { SubscriptionsService } from './subscriptions.service';

@ApiTags('subscriptions', 'Portal web')
@ApiBearerAuth()
@Controller('subscriptions')
@UseGuards(AuthorizationGuard)
export class SubscriptionPlansController {
  constructor(private readonly subscriptions: SubscriptionsService) {}

  @Get('plans')
  @Authorize('plan', 'read')
  @ApiOperation({
    summary: 'Catálogo comercial de planes',
    description:
      'Precio por periodicidad, límites comerciales y beneficios de cada nivel. Reutiliza los identificadores `free`, `basic` y `premium` del catálogo de planes. Los importes van como string.',
  })
  @ApiOkResponse({ description: 'Catálogo vigente.' })
  listPlans() {
    return this.subscriptions.listPlans();
  }

  @Get('plans/:planId')
  @Authorize('plan', 'read')
  @ApiOperation({
    summary: 'Detalle comercial de un plan',
    description:
      'Nombre, precio por periodicidad, límites y beneficios del plan. Requiere sesión. Un identificador desconocido responde 404.',
  })
  @ApiOkResponse({ description: 'Plan con precio, límites y beneficios.' })
  @ApiNotFoundResponse({ description: 'El plan no existe en el catálogo.' })
  getPlan(@Param('planId') planId: string) {
    return this.subscriptions.getPlan(planId);
  }
}

@ApiTags('subscriptions', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentSubscriptionsController {
  constructor(private readonly subscriptions: SubscriptionsService) {}

  @Get('subscription')
  @Authorize('establishment', 'read')
  @ApiOperation({
    summary: 'Plan vigente y estado de la suscripción',
    description:
      'Devuelve el plan contratado, el plan efectivo (Free mientras no haya pago confirmado), la fecha del próximo cobro, los límites aplicables, los consentimientos y los últimos períodos. Una sede sin suscripción responde con `status: "none"` y plan Free.',
  })
  @ApiOkResponse({ description: 'Estado de la suscripción.' })
  getCurrent(@Param('establishmentId') establishmentId: string) {
    return this.subscriptions.getCurrent(establishmentId);
  }

  @Post('subscription')
  @Authorize('establishment', 'update')
  @ApiOperation({
    summary: 'Contratar un plan',
    description:
      'Crea la suscripción y el primer período, y devuelve la sesión de checkout. El plan no se aplica hasta que el webhook confirme el pago: mientras tanto la sede sigue con los límites Free. Repetir el alta responde 409.',
  })
  @ApiCreatedResponse({ description: 'Suscripción creada con sesión de pago.' })
  @ApiResponse({ status: 409, description: 'La sede ya tiene suscripción.' })
  @ApiResponse({ status: 503, description: 'Cobro no habilitado.' })
  start(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Body() dto: StartSubscriptionDto,
  ) {
    return this.subscriptions.start(establishmentId, user.userId, dto);
  }

  @Post('subscription/payment-session')
  @Authorize('establishment', 'update')
  @ApiOperation({
    summary: 'Sesión de pago del período pendiente',
    description:
      'Reutiliza la sesión viva del período. Tras un rechazo definitivo abre el siguiente intento sobre el mismo período; el proceso diario respeta la ventana de reintento.',
  })
  @ApiCreatedResponse({ description: 'Sesión de pago creada o reutilizada.' })
  @ApiResponse({ status: 409, description: 'No hay período pendiente o ya está pagado.' })
  startPayment(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Query('periodId', new ParseUUIDPipe({optional:true})) periodId?:string,
  ) {
    return this.subscriptions.createPaymentSession(
      establishmentId,
      user.userId, undefined, periodId,
    );
  }

  @Post('subscription/upgrade')
  @Authorize('establishment', 'update')
  @ApiOperation({
    summary: 'Activar una cotización de ascenso',
    description:
      'Exige `confirmed: true` y crea el cargo por el importe restante del ciclo. El plan nuevo se aplica solo cuando el webhook confirma el pago.',
  })
  @ApiCreatedResponse({ description: 'Cargo creado con sesión de pago.' })
  @ApiResponse({ status: 409, description: 'Cotización caducada, ya confirmada o no vigente.' })
  confirmUpgrade(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Body() dto: ConfirmUpgradeDto,
  ) {
    return this.subscriptions.confirmUpgrade(
      establishmentId,
      user.userId,
      dto.quoteId,
      dto.confirmed,
    );
  }

  @Post('subscription/upgrade-quote')
  @Authorize('establishment', 'update')
  @ApiOperation({
    summary: 'Cotizar un ascenso por el importe restante del ciclo',
    description:
      'Prorratea el plan objetivo y resta el valor no consumido del plan actual. No cobra ni cambia el plan: la cotización se activa con `POST .../upgrade` y `confirmed: true`, y el plan se aplica solo cuando el webhook confirma el pago. La cotización caduca a los 30 minutos.',
  })
  @ApiCreatedResponse({ description: 'Cotización creada.' })
  @ApiResponse({ status: 409, description: 'La suscripción no está activa o el plan no es superior.' })
  quoteUpgrade(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Body() dto: UpgradeQuoteDto,
  ) {
    return this.subscriptions.quoteUpgrade(
      establishmentId,
      user.userId,
      dto.planId,
    );
  }

  @Post('subscription/downgrade')
  @Authorize('establishment', 'update')
  @ApiOperation({
    summary: 'Programar el descenso para el próximo ciclo',
    description:
      'No cambia el plan actual. Registra el plan destino y su fecha de efecto en el fin del ciclo pagado; se aplica al confirmarse el siguiente pago. Bajar a `free` también cancela la renovación.',
  })
  @ApiCreatedResponse({ description: 'Descenso programado.' })
  @ApiResponse({ status: 409, description: 'La suscripción no está activa o el plan no es inferior.' })
  scheduleDowngrade(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Body() dto: DowngradeDto,
  ) {
    return this.subscriptions.scheduleDowngrade(
      establishmentId,
      user.userId,
      dto.planId,
    );
  }

  @Get('subscription/consents')
  @Authorize('establishment', 'read')
  @ApiOperation({
    summary: 'Consentimientos de datos vigentes',
    description:
      'Estado de `stored_reference` y `masked_card_data`. Son independientes del consentimiento de cobro automático.',
  })
  @ApiOkResponse({ description: 'Consentimientos vigentes.' })
  listConsents(@Param('establishmentId') establishmentId: string) {
    return this.subscriptions.listConsents(establishmentId);
  }

  @Post('subscription/consents')
  @Authorize('establishment', 'update')
  @ApiOperation({
    summary: 'Conceder un consentimiento de datos',
    description:
      'Consentimiento explícito para almacenar la referencia tokenizada o los dígitos enmascarados. No habilita el cobro automático: ese consentimiento es otro y también revocable.',
  })
  @ApiCreatedResponse({ description: 'Consentimiento concedido (o ya vigente).' })
  @ApiNotFoundResponse({ description: 'La sede no tiene suscripción.' })
  grantConsent(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Body() dto: GrantConsentDto,
  ) {
    return this.subscriptions.grantConsent(
      establishmentId,
      user.userId,
      dto.type,
    );
  }

  @Delete('subscription/consents/:type')
  @Authorize('establishment', 'update')
  @ApiOperation({
    summary: 'Revocar un consentimiento de datos',
    description:
      'Revoca el consentimiento y borra lo que protegía: la referencia tokenizada o los dígitos enmascarados.',
  })
  @ApiOkResponse({ description: 'Consentimiento revocado.' })
  @ApiNotFoundResponse({ description: 'Ese consentimiento no estaba vigente.' })
  revokeConsent(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Param('type', new ParseEnumPipe(SubscriptionConsentType))
    type: SubscriptionConsentType,
  ) {
    return this.subscriptions.revokeConsent(
      establishmentId,
      user.userId,
      type,
    );
  }

  @Post('subscription/auto-charge-consent')
  @Authorize('establishment', 'update')
  @ApiOperation({
    summary: 'Conceder el consentimiento de cobro automático',
    description:
      'Consentimiento revocable y separado del almacenamiento de datos. No implica guardar tarjeta ni referencia tokenizada.',
  })
  @ApiCreatedResponse({ description: 'Consentimiento de cobro automático concedido.' })
  grantAutoChargeConsent(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
  ) {
    return this.subscriptions.grantAutoChargeConsent(
      establishmentId,
      user.userId,
    );
  }

  @Delete('subscription/auto-charge-consent')
  @Authorize('establishment', 'update')
  @ApiOperation({
    summary: 'Revocar el consentimiento de cobro automático',
    description:
      'Deja de autorizar cobros automáticos sin cancelar la suscripción; los períodos se siguen pudiendo pagar con una sesión de checkout.',
  })
  @ApiOkResponse({ description: 'Consentimiento de cobro automático revocado.' })
  revokeAutoChargeConsent(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
  ) {
    return this.subscriptions.revokeAutoChargeConsent(
      establishmentId,
      user.userId,
    );
  }

  @Post('subscription/payment-method')
  @Authorize('establishment', 'update')
  @ApiOperation({
    summary: 'Guardar referencia tokenizada y datos enmascarados',
    description:
      'Exige el consentimiento del dato correspondiente. DaviPay no expone todavía un contrato de tokenización verificado, así que responde 501 sin llamar a ningún endpoint inventado.',
  })
  @ApiCreatedResponse({ description: 'Método guardado.' })
  @ApiResponse({ status: 403, description: 'Falta el consentimiento del dato.' })
  @ApiResponse({ status: 501, description: 'El proveedor no soporta tokenización.' })
  attachPaymentMethod(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId') establishmentId: string,
    @Body() dto: AttachPaymentMethodDto,
  ) {
    return this.subscriptions.attachPaymentMethod(
      establishmentId,
      user.userId,
      dto,
    );
  }
}
