import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { DailyBillingSummary } from './subscriptions.types';
import { SubscriptionsDailyModule } from './subscriptions-daily.module';
import { SubscriptionsService } from './subscriptions.service';

/** Crea el contexto Nest que ejecuta la facturación. Inyectable en pruebas. */
export type BillingContextFactory = () => Promise<INestApplicationContext>;

export interface SubscriptionsDailyOptions {
  /** Argumentos del proceso, sin el ejecutable ni el script. */
  argv?: readonly string[];
  /** Instante de la corrida; por defecto, el reloj del proceso. */
  now?: Date;
  /** Solo pruebas: sustituye el arranque real del contexto. */
  createContext?: BillingContextFactory;
}

export type SubscriptionsDailyResult = DailyBillingSummary & { dryRun: boolean };

function createBillingContext(): Promise<INestApplicationContext> {
  return NestFactory.createApplicationContext(SubscriptionsDailyModule, {
    logger: ['error', 'warn'],
  });
}

/**
 * Corre el cobro diario sobre el contexto mínimo de facturación.
 *
 * `--dry-run` recorre el mismo conjunto de vencidas y devuelve el mismo
 * resumen, pero no crea períodos, cobros ni eventos, ni abre sesiones de pago.
 * Como el contexto no arranca los trabajadores de reservas, la simulación no
 * convive con temporizadores ajenos que pudieran escribir por su cuenta.
 */
export async function runSubscriptionsDaily(
  options: SubscriptionsDailyOptions = {},
): Promise<SubscriptionsDailyResult> {
  const argv = options.argv ?? [];
  const dryRun = argv.includes('--dry-run');
  const context = await (options.createContext ?? createBillingContext)();

  try {
    const subscriptions = context.get(SubscriptionsService);
    const summary = await subscriptions.runDailyBilling(
      options.now ?? new Date(),
      { dryRun },
    );
    return { dryRun, ...summary };
  } finally {
    await context.close();
  }
}
