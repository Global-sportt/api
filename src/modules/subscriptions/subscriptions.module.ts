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
import { AuthModule } from '@/modules/auth/auth.module';
import { BillingNoticesService } from './billing-notices.service';
import { TransferReportsController, MasterTransfersController } from './transfer-reports.controller';
import { TransferReportsService } from './transfer-reports.service';
import { BillingCampaignsService } from './billing-campaigns.service';
import { BillingCampaignsController, RedeemController } from './billing-campaigns.controller';
import { CheckoutValidationService } from './checkout-validation.service';
import { CheckoutValidationController } from './checkout-validation.controller';
import { BillingAdminService } from './billing-admin.service';
import { BillingAdminController } from './billing-admin.controller';
import { SubscriptionScheduler } from './subscriptions.scheduler';
import { SubscriptionReconciliationService } from './subscription-reconciliation.service';
import { SubscriptionsService } from './subscriptions.service';

@Module({
  imports: [AuthzModule, CardPaymentsModule, AuthModule],
  controllers: [
    BillingAdminController,
    CheckoutValidationController,
    BillingCampaignsController,
    RedeemController,
    TransferReportsController,
    MasterTransfersController,
    PublicPlansController,
    SubscriptionPlansController,
    EstablishmentSubscriptionsController,
    SubscriptionWebhookController,
  ],
  providers: [
    CheckoutValidationService,
    BillingAdminService,
    BillingCampaignsService,
    TransferReportsService,
    BillingNoticesService,
    SubscriptionsService,
    SubscriptionScheduler,
    SubscriptionReconciliationService,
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
