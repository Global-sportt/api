import { Module } from '@nestjs/common';
import { CapabilityResolver } from './capability-resolver.service';
import { PlanCapabilityGuard } from './plan-capability.guard';

/**
 * Capacidades de plan.
 *
 * Se mantiene separado de `AuthzModule` a propósito: los permisos de grupo los
 * decide Cerbos y viven en `security_groups`; las capacidades las decide el
 * plan del establecimiento y viven en `plans`/`plan_benefits`. Comparten la
 * misma versión de autorización para la caché, no la misma política.
 */
@Module({
  providers: [CapabilityResolver, PlanCapabilityGuard],
  exports: [CapabilityResolver, PlanCapabilityGuard],
})
export class PlanCapabilitiesModule {}
