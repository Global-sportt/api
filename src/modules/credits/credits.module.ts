import { Module } from '@nestjs/common';
import { AUTHZ_PERMISSION_RESOLVER } from '@/common/authz/authorization.types';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { AuthzModule } from '@/common/authz/authz.module';
import { PermissionResolver } from '@/common/authz/permission-resolver.service';
import { TenantGuard } from '@/common/guards/tenant.guard';
import { CreditsController } from './credits.controller';
import { CreditsService } from './credits.service';

/**
 * Cuentas por cobrar (créditos) por reserva y sede. Todas las rutas se
 * resuelven contra el `establishmentId` del path; `TenantGuard` y Cerbos
 * rechazan sedes ajenas y jugadores antes de llegar al servicio.
 */
@Module({
  imports: [AuthzModule],
  controllers: [CreditsController],
  providers: [
    CreditsService,
    TenantGuard,
    AuthorizationGuard,
    {
      provide: AUTHZ_PERMISSION_RESOLVER,
      useExisting: PermissionResolver,
    },
  ],
  exports: [CreditsService],
})
export class CreditsModule {}
