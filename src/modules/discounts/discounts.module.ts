import { Module } from '@nestjs/common';
import { AUTHZ_PERMISSION_RESOLVER } from '@/common/authz/authorization.types';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { AuthzModule } from '@/common/authz/authz.module';
import { PermissionResolver } from '@/common/authz/permission-resolver.service';
import { TenantGuard } from '@/common/guards/tenant.guard';
import {
  DiscountCodesController,
  PublicDiscountCodesController,
} from './discount-codes.controller';
import { DiscountCodesService } from './discount-codes.service';
import { PromotionsController } from './promotions.controller';
import { PromotionsService } from './promotions.service';

/**
 * Códigos de descuento y promociones. Reutiliza el recurso Cerbos `price`
 * (`price:read` / `price:manage`) porque el código es una regla de precio de
 * la sede; no se añade un permiso nuevo al catálogo.
 */
@Module({
  imports: [AuthzModule],
  controllers: [
    DiscountCodesController,
    PublicDiscountCodesController,
    PromotionsController,
  ],
  providers: [
    DiscountCodesService,
    PromotionsService,
    TenantGuard,
    AuthorizationGuard,
    {
      provide: AUTHZ_PERMISSION_RESOLVER,
      useExisting: PermissionResolver,
    },
  ],
  exports: [DiscountCodesService, PromotionsService],
})
export class DiscountsModule {}
