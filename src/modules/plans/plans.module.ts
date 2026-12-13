import { Module } from '@nestjs/common';
import { AuthzModule } from '@/common/authz/authz.module';
import { PlanCapabilitiesModule } from '@/common/plans/plan-capabilities.module';
import { EstablishmentCapabilitiesController } from './establishment-capabilities.controller';
import { PlansController } from './plans.controller';
import { PlansService } from './plans.service';

/**
 * Planes y capacidades del establecimiento.
 *
 * - `PlansController`: catálogo del Maestro (`plan:manage`).
 * - `EstablishmentCapabilitiesController`: proyección de la sede para clientes.
 * - `PlansService`: creación del plan y lectura de capacidades.
 */
@Module({
  imports: [AuthzModule, PlanCapabilitiesModule],
  controllers: [PlansController, EstablishmentCapabilitiesController],
  providers: [PlansService],
  exports: [PlansService],
})
export class PlansModule {}
