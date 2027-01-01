import {
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { validateEnv } from './config/env';
import { AppConfigModule } from './config/app-config.module';
import { LoggingModule } from './common/logging/logging.module';
import { ProblemDetailsFilter } from './common/filters/problem-details.filter';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { AuthenticationMiddleware } from './common/middleware/authentication.middleware';
import { BrowserRequestMiddleware } from './common/middleware/browser-request.middleware';
import { EventsAccessMiddleware } from './common/middleware/events-access.middleware';
import { RequestContextMiddleware } from './common/middleware/request-context.middleware';
import { SecurityMiddleware } from './common/middleware/security.middleware';
import { createValidationPipe } from './common/validation/validation';
import { PrismaModule } from './prisma/prisma.module';
import { UsersModule } from './modules/users/users.module';
import { AuthModule } from './modules/auth/auth.module';
import { HealthModule } from './modules/health/health.module';
import { AuthzModule } from './common/authz/authz.module';
import { EstablishmentsModule } from './modules/establishments/establishments.module';
import { SpacesModule } from './modules/spaces/spaces.module';
import { BookingsModule } from './modules/bookings/bookings.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { ShiftsModule } from './modules/shifts/shifts.module';
import { CustomersModule } from './modules/customers/customers.module';
import { ReportsModule } from './modules/reports/reports.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { CardPaymentsModule } from './modules/card-payments/card-payments.module';
import { ChatModule } from './modules/chat/chat.module';
import { CreditsModule } from './modules/credits/credits.module';
import { DiscountsModule } from './modules/discounts/discounts.module';
import { UploadsModule } from './modules/uploads/uploads.module';
import { PortalModule } from './modules/portal/portal.module';
import { LeadsModule } from './modules/leads/leads.module';
import { PlansModule } from './modules/plans/plans.module';
import { MarketingModule } from './modules/marketing/marketing.module';
import { NewsModule } from './modules/news/news.module';
import { CallsModule } from './modules/calls/calls.module';
import { EventosModule } from './modules/eventos/eventos.module';
import { SubscriptionsModule } from './modules/subscriptions/subscriptions.module';
import { VenueReviewsModule } from './modules/reviews/venue-reviews.module';
import { VenueRecommendationsModule } from './modules/venue-recommendations/venue-recommendations.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      envFilePath: [
        '.env.local',
        '.env',
        'apps/api/.env.local',
        'apps/api/.env',
      ],
      validate: (raw) => validateEnv(raw as Record<string, unknown>),
    }),
    AppConfigModule,
    PrismaModule,
    LoggingModule,
    ThrottlerModule.forRoot([
      {
        ttl: 60_000,
        limit: 120,
      },
    ]),
    UsersModule,
    AuthModule,
    HealthModule,
    AuthzModule,
    EstablishmentsModule,
    SpacesModule,
    BookingsModule,
    ShiftsModule,
    DashboardModule,
    CustomersModule,
    ReportsModule,
    PaymentsModule,
    CardPaymentsModule,
    ChatModule,
    CreditsModule,
    DiscountsModule,
    UploadsModule,
    PortalModule,
    LeadsModule,
    PlansModule,
    MarketingModule,
    NewsModule,
    CallsModule,
    EventosModule,
    SubscriptionsModule,
    VenueReviewsModule,
    VenueRecommendationsModule,
  ],
  providers: [
    EventsAccessMiddleware,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_FILTER,
      useClass: ProblemDetailsFilter,
    },
    {
      provide: APP_PIPE,
      useFactory: () => createValidationPipe(),
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(
        RequestContextMiddleware,
        // Antes del controlador: origen exacto del portal y procedencia del
        // navegador, sin exigir cabeceras a la app móvil ni a los webhooks.
        BrowserRequestMiddleware,
        SecurityMiddleware,
        AuthenticationMiddleware,
      )
      .forRoutes({ path: '{*splat}', method: RequestMethod.ALL });

    // Después de autenticar: la puerta de grupo de eventos solo mira el
    // principal ya resuelto. La acción concreta la decide Cerbos.
    consumer.apply(EventsAccessMiddleware).forRoutes(
      {
        path: 'establishments/:establishmentId/eventos/{*path}',
        method: RequestMethod.ALL,
      },
      { path: 'eventos/{*path}', method: RequestMethod.ALL },
      { path: 'me/eventos/{*path}', method: RequestMethod.ALL },
    );
  }
}
