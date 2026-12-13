import { Module } from '@nestjs/common';
import { AuthModule } from '@/modules/auth/auth.module';
import { EstablishmentsModule } from '@/modules/establishments/establishments.module';
import { OwnerOnboardingService } from './owner-onboarding.service';
import { PortalEstablishmentsService } from './portal-establishments.service';
import { PortalController } from './portal.controller';

/**
 * Onboarding del portal web.
 *
 * `owner-onboarding` reutiliza el alta de sede y los grupos de tenant de
 * `EstablishmentsModule` y los servicios de credenciales de `AuthModule`, para
 * que el usuario nuevo quede exactamente igual que en `/auth/register`.
 */
@Module({
  imports: [AuthModule, EstablishmentsModule],
  controllers: [PortalController],
  providers: [OwnerOnboardingService, PortalEstablishmentsService],
})
export class PortalModule {}
