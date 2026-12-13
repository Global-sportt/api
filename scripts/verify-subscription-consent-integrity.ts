/**
 * Verificación contra PostgreSQL real de la integridad de los consentimientos y
 * de la auditoría de suscripciones (hallazgos de la revisión #80).
 *
 * Comprueba lo que un mock no puede probar:
 *
 *  1. El índice único parcial `subscription_consents_single_active_key` existe,
 *     es único y cubre solo las filas vigentes.
 *  2. PostgreSQL rechaza un segundo consentimiento vigente del mismo tipo
 *     (23505) y permite volver a conceder tras revocar (histórico conservado).
 *  3. Dos concesiones simultáneas dejan una sola fila vigente y un solo evento
 *     `consent_granted`; las dos peticiones responden el mismo consentimiento.
 *  4. Dos revocaciones simultáneas revocan una vez: un solo evento, el dato
 *     protegido borrado y la segunda petición sin escribir nada.
 *  5. El consentimiento de cobro automático concurrente escribe una sola vez.
 *  6. `subscription_started` y `payment_session_created` comparten transacción
 *     con su cambio local: si el evento no se puede insertar, el alta (o el
 *     cargo) se revierte entero.
 *
 * Uso (base efímera, nunca la de producción):
 *
 *   DATABASE_URL='postgresql://…/reservas_test?schema=public' \
 *     npx ts-node scripts/verify-subscription-consent-integrity.ts
 */
import { randomUUID } from 'node:crypto';
import {
  PrismaClient,
  SubscriptionChargeStatus,
  SubscriptionStatus,
} from '@prisma/client';
import type { AppConfigService } from '../src/config/app-config.service';
import type { AppLogger } from '../src/common/logging/app-logger.service';
import type { PaymentGateway } from '../src/modules/card-payments/gateway/payment-gateway.types';
import { SubscriptionConsentService } from '../src/modules/subscriptions/subscriptions-consents.service';
import { SubscriptionPaymentsService } from '../src/modules/subscriptions/subscriptions-payments.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  TEST_DATABASE_NAME,
  inspectTestDatabaseUrl,
} from '../src/config/test-database';

const prisma = new PrismaClient();

let failures = 0;

function check(name: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    console.log(`[OK]   ${name}`);
    return;
  }
  failures += 1;
  console.log(`[FAIL] ${name}`, detail === undefined ? '' : detail);
}

function assertTestDatabase(url: string | undefined): void {
  if (!url) throw new Error('DATABASE_URL es obligatoria');
  // La base se compara por nombre parseado, no por coincidencia de texto: el
  // guard de los e2e (`inspectTestDatabaseUrl`) es la única autoridad y no hay
  // override ni regex que un esquema o un host puedan satisfacer por accidente.
  const { databaseName } = inspectTestDatabaseUrl(url, {});
  if (databaseName !== TEST_DATABASE_NAME) {
    throw new Error('DATABASE_URL debe apuntar a reservas_test');
  }
}

const logger = {
  raw: { info: () => undefined, warn: () => undefined },
  error: () => undefined,
} as unknown as AppLogger;

const config = {
  davipayConfig: {
    baseUrl: 'https://gateway.test',
    checkoutScriptUrl: 'https://gateway.test/checkout.js',
    publicKey: 'pub',
    privateKey: 'priv',
    customerId: 'customer',
    pKey: 'pkey',
    testMode: true,
    rejectInternational: true,
    internationalSurchargeRate: 0.008,
  },
  apiPublicUrl: 'http://localhost:3000/api/v1',
  env: { WEB_APP_URL: 'http://localhost:5173' },
} as unknown as AppConfigService;

/** Gateway con respuesta fija: aquí no se prueba la pasarela, su posición. */
const gateway = {
  createCheckoutSession: async () => ({
    sessionId: `sess_${randomUUID()}`,
    checkoutScriptUrl: 'https://gateway.test/checkout.js',
    testMode: true,
  }),
} as unknown as PaymentGateway;

interface Fixture {
  establishmentId: string;
  actorId: string;
}

async function seedFixture(): Promise<Fixture> {
  const suffix = randomUUID().slice(0, 8);
  const establishment = await prisma.establishment.create({
    data: {
      name: `Sede consentimientos ${suffix}`,
      slug: `sede-consentimientos-${suffix}`,
    },
    select: { id: true },
  });
  const actor = await prisma.user.create({
    data: { email: `consent-${suffix}@example.test` },
    select: { id: true },
  });

  return { establishmentId: establishment.id, actorId: actor.id };
}

async function seedSubscription(fixture: Fixture): Promise<string> {
  const subscription = await prisma.subscription.create({
    data: {
      establishmentId: fixture.establishmentId,
      planId: 'basic',
      status: SubscriptionStatus.active,
      periodicity: 'monthly',
      priceMinor: 49_900n,
      currency: 'COP',
      nextChargeAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
    },
    select: { id: true },
  });

  return subscription.id;
}

async function activeConsents(subscriptionId: string): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ total: bigint }>>`
    SELECT count(*)::bigint AS total
      FROM "subscription_consents"
     WHERE "subscription_id" = ${subscriptionId}::uuid
       AND "revoked_at" IS NULL
  `;
  return Number(rows[0].total);
}

async function countEvents(subscriptionId: string, type: string): Promise<number> {
  const total = await prisma.subscriptionEvent.count({
    where: { subscriptionId, type },
  });
  return total;
}

/**
 * Fuerza el fallo del INSERT de un tipo de evento para probar que el cambio
 * local y su auditoría comparten commit. La tabla de control es visible desde
 * cualquier conexión del pool, a diferencia de una GUC de sesión.
 */
async function installEventFailureTrap(): Promise<void> {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "verify_event_failure_traps" ("type" TEXT PRIMARY KEY);
  `);
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION "verify_fail_subscription_event"() RETURNS trigger AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM "verify_event_failure_traps" WHERE "type" = NEW."type") THEN
        RAISE EXCEPTION 'verify: simulated event insert failure for %', NEW."type";
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
  `);
  await prisma.$executeRawUnsafe(`
    DROP TRIGGER IF EXISTS "verify_fail_subscription_event" ON "subscription_events";
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TRIGGER "verify_fail_subscription_event"
      BEFORE INSERT ON "subscription_events"
      FOR EACH ROW EXECUTE FUNCTION "verify_fail_subscription_event"();
  `);
}

async function trapEvent(type: string): Promise<void> {
  await prisma.$executeRawUnsafe(
    `INSERT INTO "verify_event_failure_traps" ("type") VALUES ($1)
       ON CONFLICT ("type") DO NOTHING`,
    type,
  );
}

async function untrapEvent(type: string): Promise<void> {
  await prisma.$executeRawUnsafe(
    `DELETE FROM "verify_event_failure_traps" WHERE "type" = $1`,
    type,
  );
}

async function removeEventFailureTrap(): Promise<void> {
  await prisma.$executeRawUnsafe(
    `DROP TRIGGER IF EXISTS "verify_fail_subscription_event" ON "subscription_events"`,
  );
  await prisma.$executeRawUnsafe(
    `DROP FUNCTION IF EXISTS "verify_fail_subscription_event"()`,
  );
  await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "verify_event_failure_traps"`);
}

async function checkPartialUniqueIndex(): Promise<void> {
  const rows = await prisma.$queryRaw<
    Array<{ indexdef: string; schemaname: string }>
  >`
    SELECT schemaname, indexdef
      FROM pg_indexes
     WHERE schemaname = current_schema()
       AND indexname = 'subscription_consents_single_active_key'
  `;

  check(
    'existe el índice único parcial de consentimientos',
    rows.length === 1,
    rows,
  );
  const definition = rows[0]?.indexdef ?? '';
  check(
    'el índice es único por (suscripción, tipo) y solo sobre filas vigentes',
    definition.includes('CREATE UNIQUE INDEX') &&
      definition.includes('(subscription_id, type)') &&
      definition.includes('WHERE (revoked_at IS NULL)'),
    definition,
  );

  const fixture = await seedFixture();
  const subscriptionId = await seedSubscription(fixture);

  await prisma.subscriptionConsent.create({
    data: {
      subscriptionId,
      type: 'stored_reference',
      grantedByUserId: fixture.actorId,
    },
  });

  let code = '';
  try {
    await prisma.subscriptionConsent.create({
      data: {
        subscriptionId,
        type: 'stored_reference',
        grantedByUserId: fixture.actorId,
      },
    });
  } catch (error) {
    code = (error as { code?: string }).code ?? '';
  }
  check(
    'PostgreSQL rechaza dos consentimientos vigentes del mismo tipo',
    code === 'P2002',
    code,
  );

  // Tras revocar sí cabe uno nuevo: el índice no bloquea el histórico.
  await prisma.subscriptionConsent.updateMany({
    where: { subscriptionId, type: 'stored_reference', revokedAt: null },
    data: { revokedAt: new Date(), revokedByUserId: fixture.actorId },
  });
  const regranted = await prisma.subscriptionConsent.create({
    data: {
      subscriptionId,
      type: 'stored_reference',
      grantedByUserId: fixture.actorId,
    },
    select: { id: true },
  });
  check(
    'tras revocar se puede conceder de nuevo conservando el histórico',
    regranted.id !== undefined &&
      (await prisma.subscriptionConsent.count({ where: { subscriptionId } })) === 2,
  );
}

async function checkConcurrentDataConsents(
  consents: SubscriptionConsentService,
): Promise<void> {
  const fixture = await seedFixture();
  const subscriptionId = await seedSubscription(fixture);

  const results = await Promise.allSettled([
    consents.grantConsent(fixture.establishmentId, fixture.actorId, 'stored_reference'),
    consents.grantConsent(fixture.establishmentId, fixture.actorId, 'stored_reference'),
  ]);
  const fulfilled = results.filter((result) => result.status === 'fulfilled');
  check(
    'dos concesiones simultáneas se resuelven las dos',
    fulfilled.length === 2,
    results.map((result) => (result.status === 'rejected' ? result.reason : 'ok')),
  );
  const dates = new Set(
    fulfilled.map((result) =>
      result.status === 'fulfilled' ? result.value.grantedAt : '',
    ),
  );
  check(
    'las dos peticiones responden el mismo consentimiento',
    dates.size === 1,
    [...dates],
  );
  check(
    'queda un solo consentimiento vigente',
    (await activeConsents(subscriptionId)) === 1,
  );
  check(
    'se escribe un solo evento consent_granted',
    (await countEvents(subscriptionId, 'consent_granted')) === 1,
  );

  const revocations = await Promise.allSettled([
    consents.revokeConsent(fixture.establishmentId, fixture.actorId, 'stored_reference'),
    consents.revokeConsent(fixture.establishmentId, fixture.actorId, 'stored_reference'),
  ]);
  const revoked = revocations.filter((result) => result.status === 'fulfilled');
  const refused = revocations.filter(
    (result) =>
      result.status === 'rejected' &&
      (result.reason as { code?: string }).code === 'CONSENT_NOT_GRANTED',
  );
  check(
    'dos revocaciones simultáneas revocan una sola vez',
    revoked.length === 1 && refused.length === 1,
    revocations.map((result) =>
      result.status === 'rejected' ? result.reason : 'ok',
    ),
  );
  check(
    'no queda ningún consentimiento vigente',
    (await activeConsents(subscriptionId)) === 0,
  );
  check(
    'se escribe un solo evento consent_revoked',
    (await countEvents(subscriptionId, 'consent_revoked')) === 1,
  );
  const row = await prisma.subscription.findUniqueOrThrow({
    where: { id: subscriptionId },
    select: { providerTokenRef: true, maskedCard: true },
  });
  check(
    'la revocación borra lo que el consentimiento protegía',
    row.providerTokenRef === null && row.maskedCard === null,
  );
}

async function checkConcurrentAutoCharge(
  consents: SubscriptionConsentService,
): Promise<void> {
  const fixture = await seedFixture();
  const subscriptionId = await seedSubscription(fixture);

  const results = await Promise.allSettled([
    consents.grantAutoChargeConsent(fixture.establishmentId, fixture.actorId),
    consents.grantAutoChargeConsent(fixture.establishmentId, fixture.actorId),
  ]);
  const granted = results.filter((result) => result.status === 'fulfilled');
  check(
    'dos concesiones simultáneas del cobro automático se resuelven las dos',
    granted.length === 2,
    results.map((result) => (result.status === 'rejected' ? result.reason : 'ok')),
  );
  check(
    'se escribe un solo evento auto_charge_consent_granted',
    (await countEvents(subscriptionId, 'auto_charge_consent_granted')) === 1,
  );

  const revocations = await Promise.allSettled([
    consents.revokeAutoChargeConsent(fixture.establishmentId, fixture.actorId),
    consents.revokeAutoChargeConsent(fixture.establishmentId, fixture.actorId),
  ]);
  check(
    'dos revocaciones simultáneas del cobro automático no duplican el evento',
    revocations.every((result) => result.status === 'fulfilled') &&
      (await countEvents(subscriptionId, 'auto_charge_consent_revoked')) === 1,
  );
}

async function checkStartEventSharesTransaction(
  payments: SubscriptionPaymentsService,
): Promise<void> {
  const fixture = await seedFixture();

  await installEventFailureTrap();
  await trapEvent('subscription_started');
  let rejected = false;
  try {
    await payments.start(fixture.establishmentId, fixture.actorId, {
      planId: 'basic',
      periodicity: 'monthly',
    });
  } catch {
    rejected = true;
  }
  check('el alta falla si su evento no se puede escribir', rejected);

  const afterFailure = await prisma.subscription.count({
    where: { establishmentId: fixture.establishmentId },
  });
  check(
    'el alta revertida no deja suscripción, período ni cargo',
    afterFailure === 0,
    afterFailure,
  );

  await untrapEvent('subscription_started');
  const view = await payments.start(fixture.establishmentId, fixture.actorId, {
    planId: 'basic',
    periodicity: 'monthly',
  });
  const stored = await prisma.subscription.findUniqueOrThrow({
    where: { id: view.subscriptionId },
    select: { id: true, charges: { select: { id: true } } },
  });
  check(
    'el alta confirmada deja suscripción, cargo y evento',
    stored.charges.length === 1 &&
      (await countEvents(view.subscriptionId, 'subscription_started')) === 1,
  );
}

async function checkPaymentSessionEventSharesTransaction(
  payments: SubscriptionPaymentsService,
): Promise<void> {
  const fixture = await seedFixture();
  const subscriptionId = await seedSubscription(fixture);
  const period = await prisma.subscriptionPeriod.create({
    data: {
      subscriptionId,
      startsAt: new Date(Date.now() - 24 * 60 * 60_000),
      endsAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
      dueAt: new Date(Date.now() - 24 * 60 * 60_000),
      amountMinor: 49_900n,
      currency: 'COP',
      planId: 'basic',
    },
    select: { id: true },
  });
  await prisma.subscriptionCharge.create({
    data: {
      subscriptionId,
      periodId: period.id,
      attempt: 1,
      reference: `sub_${randomUUID()}`,
      amountMinor: 49_900n,
      currency: 'COP',
      status: SubscriptionChargeStatus.declined,
    },
  });

  await installEventFailureTrap();
  await trapEvent('payment_session_created');
  let rejected = false;
  try {
    await payments.createPaymentSession(fixture.establishmentId, fixture.actorId);
  } catch {
    rejected = true;
  }
  check('la sesión de pago falla si su evento no se puede escribir', rejected);
  const chargesAfterFailure = await prisma.subscriptionCharge.count({
    where: { subscriptionId },
  });
  check(
    'la sesión revertida no deja un cargo huérfano',
    chargesAfterFailure === 1,
    chargesAfterFailure,
  );

  await untrapEvent('payment_session_created');
  const view = await payments.createPaymentSession(
    fixture.establishmentId,
    fixture.actorId,
  );
  const chargesAfterSuccess = await prisma.subscriptionCharge.count({
    where: { subscriptionId },
  });
  check(
    'la sesión confirmada deja cargo y evento',
    chargesAfterSuccess === 2 &&
      view.chargeId !== undefined &&
      (await countEvents(subscriptionId, 'payment_session_created')) === 1,
    { chargesAfterSuccess, view },
  );
}

async function main(): Promise<void> {
  assertTestDatabase(process.env.DATABASE_URL);

  const prismaService = prisma as unknown as PrismaService;
  const consents = new SubscriptionConsentService(prismaService, logger);
  const payments = new SubscriptionPaymentsService(prismaService, config, gateway);

  try {
    await checkPartialUniqueIndex();
    await checkConcurrentDataConsents(consents);
    await checkConcurrentAutoCharge(consents);
    await checkStartEventSharesTransaction(payments);
    await checkPaymentSessionEventSharesTransaction(payments);
  } finally {
    await removeEventFailureTrap();
    await prisma.$disconnect();
  }

  if (failures > 0) {
    console.log(`\n${failures} comprobación(es) fallaron.`);
    process.exitCode = 1;
    return;
  }
  console.log('\nTodas las comprobaciones pasaron.');
}

void main();
