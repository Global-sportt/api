import { Module } from '@nestjs/common';
import { AUTHZ_PERMISSION_RESOLVER } from '@/common/authz/authorization.types';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { AuthzModule } from '@/common/authz/authz.module';
import { PermissionResolver } from '@/common/authz/permission-resolver.service';
import { AppLogger } from '@/common/logging/app-logger.service';
import { TenantGuard } from '@/common/guards/tenant.guard';
import { AuthModule } from '@/modules/auth/auth.module';
import { DiscountsModule } from '@/modules/discounts/discounts.module';
import { SpacesModule } from '@/modules/spaces/spaces.module';
import { BookingInsertService } from './booking-insert.service';
import { BookingNotificationsService } from './booking-notifications.service';
import { EstablishmentBookingNoticesController } from './booking-notices.controller';
import { BookingNoticeRetryService } from './booking-notice-retry.service';
import { BookingNoticesService } from './booking-notices.service';
import { EstablishmentDayCloseNoticesController } from './day-close-notices.controller';
import { BookingRemindersService } from './booking-reminders.service';
import { BookingsExpiryService } from './bookings-expiry.service';
import {
  BookingsController,
  EstablishmentAgendaController,
  EstablishmentBookingsController,
  MyBookingsController,
} from './bookings.controller';
import { BookingsService } from './bookings.service';
import { DayCloseController } from './day-close.controller';
import { DayCloseService } from './day-close.service';
import { EstablishmentNoticesService } from './establishment-notices.service';
import {
  LoggingPushTransport,
  NotificationOutboxService,
  PUSH_TRANSPORT,
} from './notification-outbox.service';

@Module({
  imports: [AuthzModule, SpacesModule, AuthModule, DiscountsModule],
  controllers: [
    BookingsController,
    MyBookingsController,
    EstablishmentBookingsController,
    EstablishmentAgendaController,
    EstablishmentBookingNoticesController,
    EstablishmentDayCloseNoticesController,
    DayCloseController,
  ],
  providers: [
    BookingsService,
    BookingInsertService,
    BookingNotificationsService,
    BookingNoticesService,
    BookingNoticeRetryService,
    BookingRemindersService,
    BookingsExpiryService,
    DayCloseService,
    EstablishmentNoticesService,
    NotificationOutboxService,
    {
      // Sin conector móvil configurado el transporte solo registra el envío:
      // no se contactan servicios reales.
      provide: PUSH_TRANSPORT,
      useFactory: (logger: AppLogger) => new LoggingPushTransport(logger),
      inject: [AppLogger],
    },
    TenantGuard,
    AuthorizationGuard,
    {
      provide: AUTHZ_PERMISSION_RESOLVER,
      useExisting: PermissionResolver,
    },
  ],
  exports: [BookingsService, BookingsExpiryService, BookingRemindersService],
})
export class BookingsModule {}
