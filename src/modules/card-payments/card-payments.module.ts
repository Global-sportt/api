import { Module } from '@nestjs/common';
import { AppError } from '@/common/errors/app-error';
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
import { DavipayClient } from './gateway/davipay.client';
import { MockDavipayGateway } from './gateway/mock-davipay.gateway';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from './gateway/payment-gateway.types';

/**
 * Last-resort gateway when the credentials are absent. Nothing should reach it
 * because the service checks the configuration first, but it keeps the module
 * bootable in environments where card payments are not configured.
 */
class DisabledGateway implements PaymentGateway {
  private unavailable(): never {
    throw new AppError(
      503,
      'CARD_PAYMENTS_DISABLED',
      'El pago con tarjeta no está habilitado.',
    );
  }

  createCheckoutSession(): Promise<never> {
    return Promise.resolve(this.unavailable());
  }

  parseConfirmation(): never {
    return this.unavailable();
  }

  verifyConfirmation(): Promise<never> {
    return Promise.resolve(this.unavailable());
  }
}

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
      useFactory: (config: AppConfigService): PaymentGateway => {
        const davipay = config.davipayConfig;
        if (!davipay) return new DisabledGateway();
        return config.davipayUseMock
          ? new MockDavipayGateway(davipay)
          : new DavipayClient(davipay);
      },
    },
  ],
  exports: [CardPaymentsService, PAYMENT_GATEWAY],
})
export class CardPaymentsModule {}
