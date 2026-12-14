import { Module } from '@nestjs/common';
import { AUTHZ_PERMISSION_RESOLVER } from '@/common/authz/authorization.types';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { AuthzModule } from '@/common/authz/authz.module';
import { PermissionResolver } from '@/common/authz/permission-resolver.service';
import { TenantGuard } from '@/common/guards/tenant.guard';
import { EstablishmentReportsController } from './reports.controller';
import { MonthlyReportService } from './reports.service';

/**
 * Establishment reports (owner dashboard).
 *
 * The resolver token is aliased to the shared `PermissionResolver` so the
 * guards and the service resolve the same principal context.
 */
@Module({
  imports: [AuthzModule],
  controllers: [EstablishmentReportsController],
  providers: [
    MonthlyReportService,
    TenantGuard,
    AuthorizationGuard,
    {
      provide: AUTHZ_PERMISSION_RESOLVER,
      useExisting: PermissionResolver,
    },
  ],
  exports: [MonthlyReportService],
})
export class ReportsModule {}
