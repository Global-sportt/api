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
 *   npm run subscriptions:daily -- --dry-run   (solo evalúa, no abre sesiones)
 *
 * `--dry-run` no existe en el servicio: se refleja aquí como una ejecución
 * normal sólo si la configuración del gateway está presente. Para inspeccionar
 * sin cobrar, ejecuta contra un entorno con DAVIPAY_USE_MOCK=true.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { SubscriptionsService } from '../src/modules/subscriptions/subscriptions.service';

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });

  try {
    const subscriptions = app.get(SubscriptionsService);
    const summary = await subscriptions.runDailyBilling();
    process.stdout.write(
      `${JSON.stringify({ event: 'subscriptions_daily', ...summary })}\n`,
    );
  } finally {
    await app.close();
  }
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
