/**
 * Proceso diario de suscripciones.
 *
 * Ejecución manual o por cron externo si se deshabilita el programador interno.
 * El proceso es idempotente:
 * el período es único por fecha de inicio y cada intento tiene una reserva
 * única. Abrir un checkout no debita una tarjeta.
 *
 * Uso:
 *   npm run subscriptions:daily
 *   npm run subscriptions:daily -- --dry-run   (evalúa y no escribe nada)
 *
 * Arranca únicamente `SubscriptionsDailyModule`, el contexto mínimo de
 * facturación, no `AppModule`: así no se levantan los trabajadores de reservas
 * (avisos, caducidad, recordatorios, reintentos) cuyos temporizadores podían
 * escribir o despachar durante la simulación.
 */
import { reasonOf } from '../src/modules/subscriptions/subscriptions-daily-attempt';
import { runSubscriptionsDaily } from '../src/modules/subscriptions/subscriptions-daily.command';

async function main(): Promise<void> {
  const { charged, ...result } = await runSubscriptionsDaily({ argv: process.argv.slice(2) });
  process.stdout.write(
    `${JSON.stringify({ event: 'subscriptions_daily', ...result, sessionsOpened: charged })}\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${JSON.stringify({
      event: 'subscriptions_daily_failed',
      reason: reasonOf(error),
    })}\n`,
  );
  process.exitCode = 1;
});
