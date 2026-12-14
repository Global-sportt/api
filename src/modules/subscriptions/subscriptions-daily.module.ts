import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { LoggingModule } from '@/common/logging/logging.module';
import { AppConfigModule } from '@/config/app-config.module';
import { AppConfigService } from '@/config/app-config.service';
import { validateEnv } from '@/config/env';
import { createPaymentGateway } from '@/modules/card-payments/gateway/payment-gateway.factory';
import { PAYMENT_GATEWAY } from '@/modules/card-payments/gateway/payment-gateway.types';
import { PrismaModule } from '@/prisma/prisma.module';
import { SubscriptionsService } from './subscriptions.service';

/**
 * Contexto mínimo de facturación para `npm run subscriptions:daily`.
 *
 * El comando diario solo necesita cobrar suscripciones. Arrancar `AppModule`
 * levantaba de paso los cuatro trabajadores de reservas (avisos, caducidad,
 * recordatorios y reintentos): sus `onModuleInit` programan temporizadores que
 * pueden despachar o escribir durante un `--dry-run` que promete no tocar nada.
 *
 * Este módulo declara **solo** lo que la facturación usa —configuración, Prisma,
 * logger, la fachada de suscripciones y la pasarela— así que no importa
 * `AppModule`, ni `SubscriptionsModule`, ni transitivamente `BookingsModule`
 * (la cadena `SubscriptionsModule → CardPaymentsModule → BookingsModule`).
 * Los controladores y sus guards tampoco entran: no hay HTTP que proteger.
 * El arranque web (`main.ts`/`AppModule`) no cambia.
 */
@Module({
  imports: [
    // Misma carga y validación de entorno que `AppModule`: el cron ejecuta el
    // proceso desde la raíz del repo y espera los mismos `.env`.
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
  ],
  providers: [
    SubscriptionsService,
    {
      provide: PAYMENT_GATEWAY,
      inject: [AppConfigService],
      useFactory: createPaymentGateway,
    },
  ],
  exports: [SubscriptionsService],
})
export class SubscriptionsDailyModule {}
