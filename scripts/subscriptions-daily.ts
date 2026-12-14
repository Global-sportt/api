/**
 * Proceso diario de suscripciones.
 *
 * No hay scheduler interno en la API: el cron externo ejecuta
 * `npm run subscriptions:daily` una vez al día. El proceso es idempotente:
 * el período es único por fecha de inicio y el cobro automático es único por
 * período, así que dos ejecuciones simultáneas no duplican nada.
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
import { runSubscriptionsDaily } from '../src/modules/subscriptions/subscriptions-daily.command';

async function main(): Promise<void> {
  const result = await runSubscriptionsDaily({ argv: process.argv.slice(2) });
  process.stdout.write(
    `${JSON.stringify({ event: 'subscriptions_daily', ...result })}\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${JSON.stringify({
      event: 'subscriptions_daily_failed',
      reason: error instanceof Error ? error.message : String(error),
    })}\n`,
  );
  process.exitCode = 1;
});
