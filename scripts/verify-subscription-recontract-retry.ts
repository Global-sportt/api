/**
 * VerificaciÃ³n contra PostgreSQL real de la recontrataciÃ³n de una suscripciÃ³n
 * vencida (hilos de la revisiÃ³n #80 sobre `subscriptions-payments.service.ts`).
 *
 * Comprueba lo que un mock no puede probar:
 *
 *  1. Si el gateway abre la sesiÃ³n pero falla la transacciÃ³n local (el evento no
 *     se puede insertar), la reclamaciÃ³n se devuelve y el error original sigue
 *     siendo el que ve el llamador.
 *  2. La devoluciÃ³n restaura *todos* los campos que la reclamaciÃ³n modifica:
 *     plan, periodicidad, precio, moneda, fechas del ciclo, `nextChargeAt`,
 *     `autoRenew`, `cancelAtPeriodEnd`, plan pendiente, `pausedAt` y
 *     `lastFailureAt`.
 *  3. La devoluciÃ³n no pisa un cambio concurrente sobre la fila reclamada ni un
 *     pago ya confirmado (estado fuera de `pending_payment` o versiÃ³n distinta).
 *  4. DespuÃ©s de la devoluciÃ³n la sede puede reintentar el alta y completarla.
 *  5. Un fallo del gateway tambiÃ©n devuelve la reclamaciÃ³n con la instantÃ¡nea
 *     completa.
 *
 * Uso (base efÃ­mera propia, nunca la de producciÃ³n; sin red de pagos):
 *
 *   CU_TEST_CONTAINER=cu-recontract-pg CU_TEST_PORT=55447 \
 *     scripts/cu-test-env.sh suite recontract
 *   CU_TEST_CONTAINER=cu-recontract-pg CU_TEST_PORT=55447 \
 *     scripts/cu-test-env.sh run recontract -- npx prisma migrate deploy
 *   CU_TEST_CONTAINER=cu-recontract-pg CU_TEST_PORT=55447 \
 *     scripts/cu-test-env.sh run recontract -- \
 *       npx ts-node scripts/verify-subscription-recontract-retry.ts
 */
import { randomUUID } from 'node:crypto';
import {
  BillingPeriodicity,
  Prisma,
  PrismaClient,
  SubscriptionPeriodStatus,
  SubscriptionStatus,
} from '@prisma/client';
import type { AppConfigService } from '../src/config/app-config.service';
import {
  TEST_DATABASE_NAME,
  inspectTestDatabaseUrl,
} from '../src/config/test-database';
import type { PaymentGateway } from '../src/modules/card-payments/gateway/payment-gateway.types';
import { SubscriptionPaymentsService } from '../src/modules/subscriptions/subscriptions-payments.service';
import type { PrismaService } from '../src/prisma/prisma.service';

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
  // Mismo guard que los e2e, sin escape: el nombre de base se parsea de la URL
  // y `ALLOW_NON_TEST_DATABASE` no aplica a este guion (borra datos y llama a
  // la pasarela), asÃ­ que se pasa un entorno vacÃ­o a propÃ³sito.
  const { databaseName } = inspectTestDatabaseUrl(url, {});
  if (databaseName !== TEST_DATABASE_NAME) {
    throw new Error(
      `DATABASE_URL debe apuntar a ${TEST_DATABASE_NAME} (recibido: ${
        databaseName ?? 'ninguno'
      })`,
    );
  }
}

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

const NOW = new Date('2027-01-20T00:00:00.000Z');
const OLD_CYCLE_START = new Date('2026-12-01T00:00:00.000Z');
const OLD_CYCLE_END = new Date('2027-01-01T00:00:00.000Z');
const OLD_PENDING_EFFECTIVE_AT = new Date('2027-01-05T00:00:00.000Z');

interface GatewayOptions {
  fail?: boolean;
  beforeAnswer?: () => Promise<void>;
}

/** Gateway falso: cuenta sesiones, puede fallar y puede simular una carrera. */
function buildGateway(options: GatewayOptions = {}) {
  const sessions: { reference: string; amountMinor: bigint }[] = [];
  const gateway = {
    async createCheckoutSession(input: { reference: string; amountMinor: bigint }) {
      if (options.beforeAnswer) await options.beforeAnswer();
      if (options.fail) throw new Error('gateway down');
      sessions.push(input);
      return {
        sessionId: `sess-${sessions.length}`,
        checkoutScriptUrl: 'https://gateway.test/checkout.js',
        testMode: true,
      };
    },
  };
  return { gateway: gateway as unknown as PaymentGateway, sessions };
}

function paymentsService(gateway: PaymentGateway): SubscriptionPaymentsService {
  return new SubscriptionPaymentsService(
    prisma as unknown as PrismaService,
    config,
    gateway,
  );
}

interface Fixture {
  establishmentId: string;
  subscriptionId: string;
  actorId: string;
}

async function seedFixture(): Promise<Fixture> {
  const suffix = randomUUID().slice(0, 8);
  const establishment = await prisma.establishment.create({
    data: {
      name: `Sede recontrataciÃ³n ${suffix}`,
      slug: `sede-recontrata-${suffix}`,
    },
    select: { id: true },
  });
  const actor = await prisma.user.create({
    data: { email: `recontract-${suffix}@example.test` },
    select: { id: true },
  });
  const subscription = await prisma.subscription.create({
    data: {
      establishmentId: establishment.id,
      planId: 'basic',
      status: SubscriptionStatus.expired,
      periodicity: BillingPeriodicity.monthly,
      priceMinor: 49_900n,
      currency: 'COP',
      currentPeriodStart: OLD_CYCLE_START,
      currentPeriodEnd: OLD_CYCLE_END,
      nextChargeAt: OLD_CYCLE_END,
      autoRenew: false,
      cancelAtPeriodEnd: true,
      pendingPlanId: 'premium',
      pendingPlanEffectiveAt: OLD_PENDING_EFFECTIVE_AT,
      pausedAt: OLD_CYCLE_END,
      lastFailureAt: OLD_CYCLE_END,
    },
    select: { id: true },
  });
  // PerÃ­odo que dejÃ³ abierto el contrato vencido: la reclamaciÃ³n lo omite
  // dentro de su transacciÃ³n, pero un rollback debe dejarlo intacto.
  await prisma.subscriptionPeriod.create({
    data: {
      subscriptionId: subscription.id,
      startsAt: OLD_CYCLE_START,
      endsAt: OLD_CYCLE_END,
      dueAt: OLD_CYCLE_START,
      amountMinor: 49_900n,
      currency: 'COP',
      planId: 'basic',
      status: SubscriptionPeriodStatus.pending,
    },
  });

  return {
    establishmentId: establishment.id,
    subscriptionId: subscription.id,
    actorId: actor.id,
  };
}

const CONTRACT_SELECT = {
  planId: true,
  periodicity: true,
  priceMinor: true,
  currency: true,
  currentPeriodStart: true,
  currentPeriodEnd: true,
  nextChargeAt: true,
  autoRenew: true,
  cancelAtPeriodEnd: true,
  pendingPlanId: true,
  pendingPlanEffectiveAt: true,
  pausedAt: true,
  lastFailureAt: true,
  status: true,
} satisfies Prisma.SubscriptionSelect;

type Contract = {
  planId: string;
  periodicity: BillingPeriodicity;
  priceMinor: bigint;
  currency: string;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  nextChargeAt: Date | null;
  autoRenew: boolean;
  cancelAtPeriodEnd: boolean;
  pendingPlanId: string | null;
  pendingPlanEffectiveAt: Date | null;
  pausedAt: Date | null;
  lastFailureAt: Date | null;
  status: SubscriptionStatus;
};

const RESTORED_CONTRACT: Contract = {
  planId: 'basic',
  periodicity: BillingPeriodicity.monthly,
  priceMinor: 49_900n,
  currency: 'COP',
  currentPeriodStart: OLD_CYCLE_START,
  currentPeriodEnd: OLD_CYCLE_END,
  nextChargeAt: OLD_CYCLE_END,
  autoRenew: false,
  cancelAtPeriodEnd: true,
  pendingPlanId: 'premium',
  pendingPlanEffectiveAt: OLD_PENDING_EFFECTIVE_AT,
  pausedAt: OLD_CYCLE_END,
  lastFailureAt: OLD_CYCLE_END,
  status: SubscriptionStatus.expired,
};

async function readContract(subscriptionId: string): Promise<Contract> {
  return prisma.subscription.findUniqueOrThrow({
    where: { id: subscriptionId },
    select: CONTRACT_SELECT,
  });
}

function contractMatches(actual: Contract): boolean {
  return (Object.keys(RESTORED_CONTRACT) as (keyof Contract)[]).every((key) => {
    const expected = RESTORED_CONTRACT[key];
    const received = actual[key];
    if (expected instanceof Date) {
      return received instanceof Date && received.getTime() === expected.getTime();
    }
    return received === expected;
  });
}

async function countRows(subscriptionId: string) {
  const [periods, charges, events] = await Promise.all([
    prisma.subscriptionPeriod.count({ where: { subscriptionId } }),
    prisma.subscriptionCharge.count({ where: { subscriptionId } }),
    prisma.subscriptionEvent.count({ where: { subscriptionId } }),
  ]);
  return { periods, charges, events };
}

async function startSubscription(
  service: SubscriptionPaymentsService,
  establishmentId: string,
  actorId: string,
) {
  return service.start(
    establishmentId,
    actorId,
    { planId: 'premium', periodicity: 'yearly' },
    NOW,
  );
}

async function scenarioGatewayFailure(): Promise<void> {
  const fixture = await seedFixture();
  const gateway = buildGateway({ fail: true });

  let error: unknown;
  try {
    await startSubscription(
      paymentsService(gateway.gateway),
      fixture.establishmentId,
      fixture.actorId,
    );
  } catch (caught) {
    error = caught;
  }

  const restored = await readContract(fixture.subscriptionId);
  const rows = await countRows(fixture.subscriptionId);

  check(
    'fallo del gateway: se conserva el error original',
    error instanceof Error && error.message === 'gateway down',
    error,
  );
  check(
    'fallo del gateway: no queda sesiÃ³n abierta',
    gateway.sessions.length === 0,
    gateway.sessions.length,
  );
  check(
    'fallo del gateway: la instantÃ¡nea restaura todos los campos',
    contractMatches(restored),
    restored,
  );
  check(
    'fallo del gateway: no se escribiÃ³ perÃ­odo, cargo ni evento',
    rows.periods === 1 && rows.charges === 0 && rows.events === 0,
    rows,
  );
}

async function scenarioLocalTransactionFailure(): Promise<void> {
  const fixture = await seedFixture();
  const gateway = buildGateway();
  // Actor inexistente: el alta del evento viola la clave forÃ¡nea y revierte
  // toda la transacciÃ³n, despuÃ©s de que el gateway ya abriÃ³ la sesiÃ³n.
  const missingActor = randomUUID();

  let error: unknown;
  try {
    await startSubscription(
      paymentsService(gateway.gateway),
      fixture.establishmentId,
      missingActor,
    );
  } catch (caught) {
    error = caught;
  }

  const restored = await readContract(fixture.subscriptionId);
  const rows = await countRows(fixture.subscriptionId);
  const oldPeriod = await prisma.subscriptionPeriod.findFirstOrThrow({
    where: { subscriptionId: fixture.subscriptionId },
    select: { status: true },
  });

  check(
    'fallo local: el gateway sÃ­ abriÃ³ una sesiÃ³n',
    gateway.sessions.length === 1,
    gateway.sessions.length,
  );
  check(
    'fallo local: se preserva el error de la transacciÃ³n, no un 409',
    error instanceof Error &&
      (error as { code?: string }).code === 'P2003' &&
      !(error as { code?: string }).code?.startsWith('SUBSCRIPTION'),
    { code: (error as { code?: string })?.code, message: (error as Error)?.message },
  );
  check(
    'fallo local: la instantÃ¡nea restaura todos los campos',
    contractMatches(restored),
    restored,
  );
  check(
    'fallo local: el perÃ­odo anterior sigue pendiente (rollback)',
    oldPeriod.status === SubscriptionPeriodStatus.pending,
    oldPeriod,
  );
  check(
    'fallo local: no quedÃ³ perÃ­odo nuevo, cargo ni evento',
    rows.periods === 1 && rows.charges === 0 && rows.events === 0,
    rows,
  );
}

async function scenarioConcurrentChange(): Promise<void> {
  const fixture = await seedFixture();
  const concurrentAt = new Date('2027-01-20T00:00:30.000Z');
  const gateway = buildGateway({
    beforeAnswer: async () => {
      // Otro cambio sobre la fila reclamada, todavÃ­a en `pending_payment`.
      await prisma.subscription.update({
        where: { id: fixture.subscriptionId },
        data: { pausedAt: concurrentAt },
      });
    },
  });

  await startSubscription(
    paymentsService(gateway.gateway),
    fixture.establishmentId,
    randomUUID(),
  ).catch(() => undefined);

  const row = await prisma.subscription.findUniqueOrThrow({
    where: { id: fixture.subscriptionId },
    select: {
      planId: true,
      status: true,
      pausedAt: true,
      currentPeriodStart: true,
    },
  });

  check(
    'cambio concurrente: la liberaciÃ³n no lo sobrescribe',
    row.planId === 'premium' &&
      row.status === SubscriptionStatus.pending_payment &&
      row.pausedAt?.getTime() === concurrentAt.getTime() &&
      row.currentPeriodStart === null,
    row,
  );
}

async function scenarioConfirmedPayment(): Promise<void> {
  const fixture = await seedFixture();
  const paidStart = new Date('2027-01-20T00:00:30.000Z');
  const paidEnd = new Date('2028-01-20T00:00:30.000Z');
  const gateway = buildGateway({
    beforeAnswer: async () => {
      // El pago se confirma antes de que la transacciÃ³n local falle.
      await prisma.subscription.update({
        where: { id: fixture.subscriptionId },
        data: {
          planId: 'premium',
          status: SubscriptionStatus.active,
          priceMinor: 959_040n,
          currentPeriodStart: paidStart,
          currentPeriodEnd: paidEnd,
          nextChargeAt: paidEnd,
        },
      });
    },
  });

  await startSubscription(
    paymentsService(gateway.gateway),
    fixture.establishmentId,
    randomUUID(),
  ).catch(() => undefined);

  const row = await prisma.subscription.findUniqueOrThrow({
    where: { id: fixture.subscriptionId },
    select: {
      planId: true,
      status: true,
      currentPeriodStart: true,
      currentPeriodEnd: true,
    },
  });

  check(
    'pago confirmado: la liberaciÃ³n no lo revierte',
    row.planId === 'premium' &&
      row.status === SubscriptionStatus.active &&
      row.currentPeriodStart?.getTime() === paidStart.getTime() &&
      row.currentPeriodEnd?.getTime() === paidEnd.getTime(),
    row,
  );
}

async function scenarioRetry(): Promise<void> {
  const fixture = await seedFixture();
  const failingGateway = buildGateway();

  await startSubscription(
    paymentsService(failingGateway.gateway),
    fixture.establishmentId,
    randomUUID(),
  ).catch(() => undefined);

  const afterFailure = await readContract(fixture.subscriptionId);

  const retryGateway = buildGateway();
  const view = await startSubscription(
    paymentsService(retryGateway.gateway),
    fixture.establishmentId,
    fixture.actorId,
  );

  const claimed = await prisma.subscription.findUniqueOrThrow({
    where: { id: fixture.subscriptionId },
    select: {
      planId: true,
      status: true,
      periodicity: true,
      priceMinor: true,
      currentPeriodStart: true,
      currentPeriodEnd: true,
      nextChargeAt: true,
    },
  });
  const periods = await prisma.subscriptionPeriod.findMany({
    where: { subscriptionId: fixture.subscriptionId },
    orderBy: { startsAt: 'asc' },
    select: { startsAt: true, status: true, planId: true },
  });
  const charge = await prisma.subscriptionCharge.findFirstOrThrow({
    where: { subscriptionId: fixture.subscriptionId },
    select: { reference: true, checkoutSessionId: true, attempt: true },
  });
  const events = await prisma.subscriptionEvent.count({
    where: { subscriptionId: fixture.subscriptionId, type: 'subscription_started' },
  });

  check(
    'reintento: la fila se habÃ­a devuelto tras el primer fallo',
    contractMatches(afterFailure),
    afterFailure,
  );
  check(
    'reintento: la segunda alta abre una sola sesiÃ³n y responde',
    retryGateway.sessions.length === 1 &&
      view.subscriptionId === fixture.subscriptionId &&
      view.amountMinor === '959040',
    { sessions: retryGateway.sessions.length, view },
  );
  check(
    'reintento: la suscripciÃ³n queda pendiente del contrato nuevo',
    claimed.planId === 'premium' &&
      claimed.status === SubscriptionStatus.pending_payment &&
      claimed.periodicity === BillingPeriodicity.yearly &&
      claimed.priceMinor === 959_040n &&
      claimed.currentPeriodStart === null &&
      claimed.currentPeriodEnd === null,
    claimed,
  );
  check(
    'reintento: el perÃ­odo anterior queda omitido y nace el nuevo',
    periods.length === 2 &&
      periods[0].status === SubscriptionPeriodStatus.skipped &&
      periods[1].status === SubscriptionPeriodStatus.pending &&
      periods[1].startsAt.getTime() === NOW.getTime() &&
      periods[1].planId === 'premium',
    periods,
  );
  check(
    'reintento: un solo cargo con la sesiÃ³n del segundo intento',
    charge.reference === view.reference &&
      charge.checkoutSessionId === 'sess-1' &&
      charge.attempt === 1 &&
      events === 1,
    { charge, events },
  );
}

async function main(): Promise<void> {
  assertTestDatabase(process.env.DATABASE_URL);

  await scenarioGatewayFailure();
  await scenarioLocalTransactionFailure();
  await scenarioConcurrentChange();
  await scenarioConfirmedPayment();
  await scenarioRetry();

  // Limpieza: las suscripciones cuelgan de la sede (cascade).
  const establishments = await prisma.establishment.findMany({
    where: {
      slug: { startsWith: 'sede-recontrata-' },
      createdAt: { gte: new Date(Date.now() - 60 * 60_000) },
    },
    select: { id: true },
  });
  await prisma.establishment.deleteMany({
    where: { id: { in: establishments.map((row) => row.id) } },
  });

  if (failures > 0) {
    console.log(`\n${failures} comprobaciones fallaron.`);
    process.exitCode = 1;
    return;
  }
  console.log('\nTodas las comprobaciones pasaron.');
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
