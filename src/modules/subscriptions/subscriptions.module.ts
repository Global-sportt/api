import { Module } from '@nestjs/common';
import { AUTHZ_PERMISSION_RESOLVER } from '@/common/authz/authorization.types';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { AuthzModule } from '@/common/authz/authz.module';
import { PermissionResolver } from '@/common/authz/permission-resolver.service';
import { TenantGuard } from '@/common/guards/tenant.guard';
import { CardPaymentsModule } from '@/modules/card-payments/card-payments.module';
import {
  EstablishmentSubscriptionsController,
  SubscriptionPlansController,
} from './subscriptions.controller';
import { SubscriptionWebhookController } from './davipay-subscription-webhook.controller';
import { PublicPlansController } from './public-plans.controller';
import { SubscriptionsService } from './subscriptions.service';

@Module({
  imports: [AuthzModule, CardPaymentsModule],
  controllers: [
    PublicPlansController,
    SubscriptionPlansController,
    EstablishmentSubscriptionsController,
    SubscriptionWebhookController,
  ],
  providers: [
    SubscriptionsService,
    TenantGuard,
    AuthorizationGuard,
    {
      provide: AUTHZ_PERMISSION_RESOLVER,
      useExisting: PermissionResolver,
    },
  ],
  exports: [SubscriptionsService],
})
export class SubscriptionsModule {}
