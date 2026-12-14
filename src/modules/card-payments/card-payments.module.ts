import { Module } from '@nestjs/common';
import { AUTHZ_PERMISSION_RESOLVER } from '@/common/authz/authorization.types';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { AuthzModule } from '@/common/authz/authz.module';
import { PermissionResolver } from '@/common/authz/permission-resolver.service';
import { TenantGuard } from '@/common/guards/tenant.guard';
import { AppConfigService } from '@/config/app-config.service';
import { BookingsModule } from '@/modules/bookings/bookings.module';
import { CardPaymentConfirmationsService } from './card-payment-confirmations.service';
import { CardPaymentsService } from './card-payments.service';
import {
  EstablishmentCardPaymentsController,
  MyCardPaymentsController,
} from './card-payments.controller';
import { DavipayWebhookController } from './davipay-webhook.controller';
import { createPaymentGateway } from './gateway/payment-gateway.factory';
import { PAYMENT_GATEWAY } from './gateway/payment-gateway.types';

@Module({
  imports: [AuthzModule, BookingsModule],
  controllers: [
    MyCardPaymentsController,
    EstablishmentCardPaymentsController,
    DavipayWebhookController,
  ],
  providers: [
    CardPaymentsService,
    // La confirmación firmada programa los recordatorios del cliente con el
    // servicio de reservas; el webhook deja de hablar con el servicio de cobros.
    CardPaymentConfirmationsService,
    TenantGuard,
    AuthorizationGuard,
    {
      provide: AUTHZ_PERMISSION_RESOLVER,
      useExisting: PermissionResolver,
    },
    {
      provide: PAYMENT_GATEWAY,
      inject: [AppConfigService],
      useFactory: createPaymentGateway,
    },
  ],
  exports: [CardPaymentsService, PAYMENT_GATEWAY],
})
export class CardPaymentsModule {}
