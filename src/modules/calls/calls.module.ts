import { Module } from '@nestjs/common';
import { AuthzModule } from '@/common/authz/authz.module';
import { PlanCapabilitiesModule } from '@/common/plans/plan-capabilities.module';
import { CallsController, MyBookingCallsController } from './calls.controller';
import { CallsService } from './calls.service';

/**
 * Convocatorias sobre reservas propias.
 *
 * `MyBookingCallsController` lanza la convocatoria (permiso `call:create` más
 * capacidad `convocatorias.lanzar`); `CallsController` la consulta y permite
 * adherirse a cualquier jugador autenticado.
 */
@Module({
  imports: [AuthzModule, PlanCapabilitiesModule],
  controllers: [MyBookingCallsController, CallsController],
  providers: [CallsService],
  exports: [CallsService],
})
export class CallsModule {}
