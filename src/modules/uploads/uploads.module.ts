import { Module } from '@nestjs/common';
import {
  AUTHZ_PERMISSION_RESOLVER,
} from '@/common/authz/authorization.types';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { AuthzModule } from '@/common/authz/authz.module';
import { PermissionResolver } from '@/common/authz/permission-resolver.service';
import { TenantGuard } from '@/common/guards/tenant.guard';
import {
  MyUploadsController,
  TenantUploadsController,
} from './uploads.controller';
import { UploadsService } from './uploads.service';

/**
 * URLs firmadas para imágenes. La API no habla con el proveedor: sólo firma
 * SigV4 en local y devuelve el ticket de carga.
 */
@Module({
  imports: [AuthzModule],
  controllers: [TenantUploadsController, MyUploadsController],
  providers: [
    UploadsService,
    TenantGuard,
    AuthorizationGuard,
    {
      provide: AUTHZ_PERMISSION_RESOLVER,
      useExisting: PermissionResolver,
    },
  ],
  exports: [UploadsService],
})
export class UploadsModule {}
