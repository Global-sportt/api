import { Module } from '@nestjs/common';
import { AUTHZ_PERMISSION_RESOLVER } from '@/common/authz/authorization.types';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { AuthzModule } from '@/common/authz/authz.module';
import { PlanCapabilitiesModule } from '@/common/plans/plan-capabilities.module';
import { PermissionResolver } from '@/common/authz/permission-resolver.service';
import { TenantGuard } from '@/common/guards/tenant.guard';
import { AppConfigService } from '@/config/app-config.service';
import { DavipayClient } from '@/modules/card-payments/gateway/davipay.client';
import { MockDavipayGateway } from '@/modules/card-payments/gateway/mock-davipay.gateway';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import { EstablishmentEventosController } from './eventos-tenant.controller';
import { EstablishmentEventosGroupsController } from './eventos-groups.controller';
import { EstablishmentEventosRegistrationsController } from './eventos-registrations.controller';
import { EstablishmentEventosScheduleController } from './eventos-schedule.controller';
import { EventRegistrationWebhookController } from './davipay-eventos-webhook.controller';
import {
  EventosPlayerController,
  MyEventosController,
} from './eventos-player.controller';
import { PublicEventosController } from './public-events.controller';
import { EVENT_CAPABILITY_PORT } from './event-capability.port';
import { PlanEventCapabilityAdapter } from './plan-event-capability.adapter';
import { PublicEventsService } from './public-events.service';
import { EventCompetitionCatalogService } from './event-competition-catalog.service';
import { EventCompetitionGroupsService } from './event-competition-groups.service';
import { EventCompetitionVenuesService } from './event-competition-venues.service';
import { EventCompetitionsService } from './event-competitions.service';
import { EventMatchesService } from './event-matches.service';
import { EventNotificationsService } from './event-notifications.service';
import { EventRegistrationPaymentsService } from './event-registration-payments.service';
import { EventRegistrationsService } from './event-registrations.service';
import { EventScheduleService } from './event-schedule.service';
import { EventSportsService } from './event-sports.service';
import { EventStandingsService } from './event-standings.service';
import { EventTeamsService } from './event-teams.service';
import { EventVenueAccessService } from './event-venue-access.service';

/**
 * Gateway de tarjeta para inscripciones. Reutiliza las clases exportadas por
 * card-payments sin modificar ese módulo; si no hay credenciales, la pasarela
 * queda deshabilitada y el endpoint responde 503.
 */
class DisabledGateway implements PaymentGateway {
  private unavailable(): never {
    throw new Error('La pasarela de tarjeta no está configurada.');
  }

  createCheckoutSession(): Promise<never> {
    return Promise.resolve(this.unavailable());
  }

  parseConfirmation(): never {
    return this.unavailable();
  }

  verifyConfirmation(): Promise<never> {
    return Promise.resolve(this.unavailable());
  }
}

/**
 * Eventos deportivos: competencias, equipos, inscripciones, pagos, partidos y
 * tablas. El detalle de modelo, estados y permisos está en ADR-007.
 */
@Module({
  imports: [AuthzModule, PlanCapabilitiesModule],
  controllers: [
    EstablishmentEventosController,
    EstablishmentEventosGroupsController,
    EstablishmentEventosRegistrationsController,
    EstablishmentEventosScheduleController,
    EventosPlayerController,
    MyEventosController,
    PublicEventosController,
    EventRegistrationWebhookController,
  ],
  providers: [
    EventSportsService,
    EventCompetitionsService,
    EventCompetitionVenuesService,
    EventCompetitionGroupsService,
    EventCompetitionCatalogService,
    PublicEventsService,
    EventVenueAccessService,
    EventRegistrationsService,
    EventTeamsService,
    EventMatchesService,
    EventScheduleService,
    EventStandingsService,
    EventRegistrationPaymentsService,
    EventNotificationsService,
    {
      provide: EVENT_CAPABILITY_PORT,
      useClass: PlanEventCapabilityAdapter,
    },
    TenantGuard,
    AuthorizationGuard,
    {
      provide: AUTHZ_PERMISSION_RESOLVER,
      useExisting: PermissionResolver,
    },
    {
      provide: PAYMENT_GATEWAY,
      inject: [AppConfigService],
      useFactory: (config: AppConfigService): PaymentGateway => {
        const davipay = config.davipayConfig;
        if (!davipay) return new DisabledGateway();
        return config.davipayUseMock
          ? new MockDavipayGateway(davipay)
          : new DavipayClient(davipay);
      },
    },
  ],
  exports: [EventCompetitionsService, EventRegistrationsService],
})
export class EventosModule {}
