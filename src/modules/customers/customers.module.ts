import { Module } from '@nestjs/common';
import { AUTHZ_PERMISSION_RESOLVER } from '../../common/authz/authorization.types';
import { AuthorizationGuard } from '../../common/authz/authorization.guard';
import { AuthzModule } from '../../common/authz/authz.module';
import { PermissionResolver } from '../../common/authz/permission-resolver.service';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { EstablishmentCustomersController } from './customers.controller';
import { CustomersService } from './customers.service';

/**
 * Establishment customers (owner dashboard reporting).
 *
 * The resolver token is aliased to the shared `PermissionResolver` so both
 * guards resolve the same principal context, as the neighbouring modules do.
 */
@Module({
  imports: [AuthzModule],
  controllers: [EstablishmentCustomersController],
  providers: [
    CustomersService,
    TenantGuard,
    AuthorizationGuard,
    {
      provide: AUTHZ_PERMISSION_RESOLVER,
      useExisting: PermissionResolver,
    },
  ],
  exports: [CustomersService],
})
export class CustomersModule {}
