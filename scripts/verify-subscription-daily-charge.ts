/**
 * Verificación contra PostgreSQL real de la carrera del cobro diario de
 * suscripciones (PR #80, hallazgo adicional).
 *
 * Comprueba lo que un mock no puede probar:
 *
 *  1. Dos ejecuciones simultáneas del cron abren **una** sesión y dejan **un**
 *     cobro: la reserva del intento es la que serializa, no la llamada al
 *     gateway.
 *  2. Una reserva muerta (el proceso cayó entre la reserva y el gateway) se
 *     reclama en la pasada siguiente con la **misma referencia**, sin abrir un
 *     segundo cobro ni quedar bloqueada para siempre.
 *  3. Un fallo del gateway deja el intento `failed` y sin sesión; la pasada
 *     posterior lo recupera.
 *  4. La revalidación justo antes del checkout no abre sesión si el socio
 *     revocó el consentimiento entre la lectura del lote y la apertura.
 *  5. Ninguna pasada del cron ve ni escribe una suscripción que no sea la del
 *     escenario: el cliente Prisma del guion limita `findMany` al fixture en
 *     curso y aborta (dejando constancia) cualquier escritura sobre otra fila.
 *     Así los resúmenes no dependen de lo que haya en la base de test.
 *
 * Uso (base efímera, nunca la de producción). El guion crea un esquema propio
 * por ejecución (`verify_daily_<aleatorio>`, vía `?schema=`), aplica ahí las
 * migraciones (`prisma migrate deploy`) y lo borra al terminar: la base puede
 * tener datos de otras suites y este guion no los ve ni los toca. El rol de la
 * URI necesita permiso `CREATE` sobre la base.
 *
 *   DATABASE_URL='postgresql://…/reservas_test?schema=public' \
 *     npx ts-node scripts/verify-subscription-daily-charge.ts
 *
 * `CU_KEEP_VERIFY_SCHEMA=1` conserva el esquema al terminar (si falla se
 * conserva igualmente y se imprime su nombre).
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  BillingPeriodicity,
  PrismaClient,
  SubscriptionChargeStatus,
  SubscriptionPeriodStatus,
  SubscriptionStatus,
} from '@prisma/client';
import type { AppLogger } from '../src/common/logging/app-logger.service';
import type { AppConfigService } from '../src/config/app-config.service';
import type { PaymentGateway } from '../src/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '../src/prisma/prisma.service';
import {
  TEST_DATABASE_NAME,
  inspectTestDatabaseUrl,
} from '../src/config/test-database';
import { SubscriptionBillingService } from '../src/modules/subscriptions/subscriptions-billing.service';
import {
  DAILY_RESERVATION_LEASE_MS,
  dailyChargeReference,
  loadDailyReservation,
  openDailyChargeAttempt,
  type ChargeClock,
} from '../src/modules/subscriptions/subscriptions-daily-attempt';

/**
 * Esquema efímero **exclusivo de esta ejecución**.
 *
 * La base (`reservas_test`) puede traer datos de otras suites o de pasadas
 * anteriores, y `runDailyBilling` recorre todas las suscripciones vencidas.
 * Para que este guion no pueda actuar sobre nada ajeno, cada ejecución crea su
 * propio esquema, migra ahí dentro y conecta Prisma con `?schema=<efímero>`: el
 * cron solo ve el esquema vacío que sembró este proceso. Al terminar se borra
 * con `DROP SCHEMA … CASCADE`; si falla, se conserva para inspección y se
 * imprime su nombre. `CU_KEEP_VERIFY_SCHEMA=1` lo conserva a propósito.
 */
const EPHEMERAL_SCHEMA_PREFIX = 'verify_daily_';
const KEEP_SCHEMA_ENV = 'CU_KEEP_VERIFY_SCHEMA';

/** URL de la base con el esquema forzado (reemplaza cualquier `?schema=`). */
function withSchema(databaseUrl: string, schema: string): string {
  const parsed = new URL(databaseUrl);
  parsed.searchParams.set('schema', schema);
  return parsed.toString();
}

function ephemeralSchemaName(): string {
  return `${EPHEMERAL_SCHEMA_PREFIX}${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

/**
 * Crea el esquema efímero y aplica ahí las migraciones. Nada de esto toca el
 * esquema `public` ni los esquemas de otras suites de la misma base.
 */
async function prepareEphemeralSchema(
  databaseUrl: string,
  schema: string,
): Promise<void> {
  const admin = new PrismaClient({
    datasourceUrl: withSchema(databaseUrl, 'public'),
  });
  try {
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
  } finally {
    await admin.$disconnect();
  }

  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: withSchema(databaseUrl, schema) },
    stdio: 'inherit',
  });

  console.log(`[verify-daily] esquema efímero de esta ejecución: ${schema}`);
}

async function dropEphemeralSchema(
  databaseUrl: string,
  schema: string,
  keep: boolean,
): Promise<void> {
  if (keep) {
    console.log(`[verify-daily] se conserva el esquema ${schema} (${KEEP_SCHEMA_ENV}=1)`);
    return;
  }
  const admin = new PrismaClient({
    datasourceUrl: withSchema(databaseUrl, 'public'),
  });
  try {
    await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    console.log(`[verify-daily] esquema efímero ${schema} eliminado`);
  } finally {
    await admin.$disconnect();
  }
}

/**
 * Alcance de fixtures.
 *
 * `runDailyBilling` enumera **todas** las suscripciones vencidas de la base. En
 * una base de test compartida (o con residuos de una pasada anterior) eso
 * cobraría suscripciones ajenas a este guion, abriría sesiones de otros
 * escenarios y haría que los resúmenes (`charged`, `skipped`) dependieran de lo
 * que hubiera en la base. El cliente Prisma de este guion restringe la
 * enumeración a la suscripción del escenario en curso y aborta —dejando
 * constancia— cualquier escritura sobre una fila ajena: el cron sigue
 * ejecutándose tal cual, pero solo puede ver ni tocar lo que sembró el guion.
 */
const fixtureScope = {
  enabled: true,
  subscriptionIds: [] as string[],
  establishmentIds: [] as string[],
  violations: [] as string[],
};

function inFixtureScope(id: string): boolean {
  return fixtureScope.subscriptionIds.includes(id);
}

function violationOfScope(model: string, operation: string, detail: string): never {
  const message = `${model}.${operation} fuera del fixture (${detail})`;
  fixtureScope.violations.push(message);
  throw new Error(`[fixture-scope] ${message}`);
}

/** Ids de un `where` de Prisma: `id`, `id.in` o `AND` anidado. */
function idsOfWhere(where: unknown): string[] | null {
  if (where === null || typeof where !== 'object') return null;
  const record = where as Record<string, unknown>;

  if (typeof record.id === 'string') return [record.id];

  const idFilter = record.id;
  if (idFilter !== null && typeof idFilter === 'object') {
    const candidate = (idFilter as { in?: unknown }).in;
    if (Array.isArray(candidate)) {
      return candidate.filter((value): value is string => typeof value === 'string');
    }
  }

  if (Array.isArray(record.AND)) {
    const nested = record.AND.map(idsOfWhere).filter(
      (ids): ids is string[] => ids !== null,
    );
    if (nested.length > 0) return nested.flat();
  }

  return null;
}

function assertWriteTarget(
  model: 'subscription' | 'establishment',
  operation: string,
  where: unknown,
): void {
  if (!fixtureScope.enabled) return;

  const ids = idsOfWhere(where);
  if (ids === null) {
    violationOfScope(model, operation, 'sin id en el where');
  }

  const allowed =
    model === 'subscription' ? inFixtureScope : (id: string) =>
      fixtureScope.establishmentIds.includes(id);
  const foreign = ids.filter((id) => !allowed(id));
  if (foreign.length > 0) {
    violationOfScope(model, operation, `id ${foreign.join(', ')}`);
  }
}

function openScopedPrisma(datasourceUrl: string): PrismaClient {
  return new PrismaClient({ datasourceUrl }).$extends({
  query: {
    subscription: {
      // El único punto por el que el cron puede sacar suscripciones ajenas.
      async findMany({ args, query }) {
        if (!fixtureScope.enabled) return query(args);
        return query({
          ...args,
          where: {
            AND: [
              (args.where ?? {}) as object,
              { id: { in: [...fixtureScope.subscriptionIds] } },
            ],
          },
        });
      },
      async update({ args, query }) {
        assertWriteTarget('subscription', 'update', args.where);
        return query(args);
      },
      async updateMany({ args, query }) {
        assertWriteTarget('subscription', 'updateMany', args.where);
        return query(args);
      },
      async delete({ args, query }) {
        assertWriteTarget('subscription', 'delete', args.where);
        return query(args);
      },
      async deleteMany({ args, query }) {
        assertWriteTarget('subscription', 'deleteMany', args.where);
        return query(args);
      },
    },
    establishment: {
      // `expireAndFree` revierte la sede al plan gratuito en la misma
      // transacción: la sede tiene que ser también del escenario.
      async update({ args, query }) {
        assertWriteTarget('establishment', 'update', args.where);
        return query(args);
      },
      async updateMany({ args, query }) {
        assertWriteTarget('establishment', 'updateMany', args.where);
        return query(args);
      },
    },
  },
  }) as unknown as PrismaClient;
}

/**
 * Cliente del esquema efímero. Se abre en `main()` después de migrarlo: el
 * aislamiento por esquema es la primera barrera y el alcance de fixtures de
 * arriba la segunda (avisa si un escenario intentara salirse).
 */
let prisma!: PrismaClient;

/** Fija el escenario en curso; las violaciones se acumulan hasta comprobarlas. */
function scopeToFixture(fixture: Fixture): void {
  fixtureScope.subscriptionIds = [fixture.subscriptionId];
  fixtureScope.establishmentIds = [fixture.establishmentId];
}

function checkFixtureScope(label: string): void {
  check(
    `${label}: no tocó suscripciones fuera del fixture`,
    fixtureScope.violations.length === 0,
    fixtureScope.violations,
  );
  fixtureScope.violations = [];
}

let failures = 0;

function check(name: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    console.log(`[OK]   ${name}`);
    return;
  }
  failures += 1;
  console.log(`[FAIL] ${name}`, detail === undefined ? '' : detail);
}

function assertTestDatabase(url: string | undefined): string {
  if (!url) throw new Error('DATABASE_URL es obligatoria');
  // Mismo guard que los e2e: nombre de base parseado, sin override ni regex.
  const { databaseName } = inspectTestDatabaseUrl(url, {});
  if (databaseName !== TEST_DATABASE_NAME) {
    throw new Error(`DATABASE_URL debe apuntar a ${TEST_DATABASE_NAME}`);
  }
  return url;
}

const logger = {
  raw: { info: () => undefined, warn: () => undefined, error: () => undefined },
} as unknown as AppLogger;

const config = {
  apiPublicUrl: 'http://localhost:3000/api/v1',
  env: { WEB_APP_URL: 'http://localhost:5173' },
} as unknown as AppConfigService;

/** Gateway falso: cuenta sesiones y puede fallar las primeras N llamadas. */
function buildGateway(failuresToInject = 0, onCheckout?: () => Promise<void> | void) {
  const sessions: { reference: string; amountMinor: bigint; currency: string }[] = [];
  let pending = failuresToInject;
  const gateway = {
    async createCheckoutSession(input: {
      reference: string;
      amountMinor: bigint;
      currency: string;
    }) {
      // Punto de interleaving: lo que ocurre mientras el gateway responde
      // (un webhook que finaliza el cargo, otra pasada que lo reclama).
      await onCheckout?.();
      if (pending > 0) {
        pending -= 1;
        throw new Error('gateway down');
      }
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

const PERIOD_START = new Date('2026-12-01T00:00:00.000Z');
const PERIOD_END = new Date('2027-01-01T00:00:00.000Z');
// Instante del escenario: fecha las filas y alimenta el reloj inyectable de los
// servicios, para que el lease no dependa de la hora real de la máquina.
const NOW = new Date('2027-01-01T00:00:05.000Z');

interface Fixture {
  establishmentId: string;
  subscriptionId: string;
}

async function seedSubscription(options: {
  autoChargeConsentAt?: Date | null;
  autoRenew?: boolean;
  withPeriod?: boolean;
  due?: boolean;
} = {}): Promise<Fixture> {
  const suffix = randomUUID().slice(0, 8);
  const establishment = await prisma.establishment.create({
    data: {
      name: `Sede cobro ${suffix}`,
      slug: `sede-cobro-${suffix}`,
      timezone: 'America/Bogota',
      currency: 'COP',
      planId: 'basic',
    },
    select: { id: true },
  });

  const subscription = await prisma.subscription.create({
    data: {
      establishmentId: establishment.id,
      planId: 'basic',
      status: SubscriptionStatus.active,
      periodicity: BillingPeriodicity.monthly,
      priceMinor: 49_900n,
      currency: 'COP',
      currentPeriodStart: PERIOD_START,
      currentPeriodEnd: PERIOD_END,
      nextChargeAt: options.due === false ? null : PERIOD_END,
      autoRenew: options.autoRenew ?? true,
      autoChargeConsentAt:
        options.autoChargeConsentAt === undefined
          ? PERIOD_START
          : options.autoChargeConsentAt,
    },
    select: { id: true },
  });

  if (options.withPeriod === true) {
    await prisma.subscriptionPeriod.create({
      data: {
        subscriptionId: subscription.id,
        startsAt: PERIOD_END,
        endsAt: new Date('2027-02-01T00:00:00.000Z'),
        dueAt: PERIOD_END,
        amountMinor: 49_900n,
        currency: 'COP',
        planId: 'basic',
        status: SubscriptionPeriodStatus.pending,
      },
    });
  }

  const fixture = {
    establishmentId: establishment.id,
    subscriptionId: subscription.id,
  };
  // A partir de aquí el cron solo puede enumerar y escribir esta suscripción.
  scopeToFixture(fixture);
  return fixture;
}

function billingService(
  gateway: PaymentGateway,
  // El lease y la versión del intento se fechan con este reloj; `runDailyBilling`
  // solo usa su `now` para elegir las suscripciones vencidas. Los escenarios
  // fijan el reloj al instante que describen (por ejemplo, la pasada siguiente).
  clock: ChargeClock = () => NOW,
): SubscriptionBillingService {
  return new SubscriptionBillingService(
    prisma as unknown as PrismaService,
    config,
    logger,
    gateway,
    clock,
  );
}

async function main(): Promise<void> {
  const databaseUrl = assertTestDatabase(process.env.DATABASE_URL);
  // Esquema propio de esta ejecución: aunque `reservas_test` ya tenga datos de
  // otras suites, este guion solo ve lo que siembra aquí.
  const schema = ephemeralSchemaName();
  await prepareEphemeralSchema(databaseUrl, schema);
  prisma = openScopedPrisma(withSchema(databaseUrl, schema));

  await prisma.plan.upsert({
    where: { id: 'free' },
    update: {},
    create: { id: 'free', name: 'Free' },
  });
  await prisma.plan.upsert({
    where: { id: 'basic' },
    update: {},
    create: { id: 'basic', name: 'Basic' },
  });

  // Vencido en el pasado: el cron lo recoge en la misma pasada.

  // 1. Colisión determinista de la reserva: dos pasadas leen el período sin
  //    cobro (lo que hacen los dos cron antes de reservar) y ambas intentan
  //    reservar el mismo intento.
  const collision = await seedSubscription({ withPeriod: true });
  const collisionPeriod = await prisma.subscriptionPeriod.findFirst({
    where: { subscriptionId: collision.subscriptionId },
    select: { id: true },
  });
  const collisionGateway = buildGateway();
  const collisionDeps = {
    prisma: prisma as unknown as PrismaService,
    config,
    logger,
    clock: () => NOW,
    gateway: collisionGateway.gateway,
  };
  const [seenA, seenB] = await Promise.all([
    loadDailyReservation(collisionDeps.prisma, collisionPeriod!.id, NOW),
    loadDailyReservation(collisionDeps.prisma, collisionPeriod!.id, NOW),
  ]);
  const collisionInput = {
    subscriptionId: collision.subscriptionId,
    period: { id: collisionPeriod!.id, amountMinor: 49_900n, currency: 'COP' },
    periodStart: PERIOD_END,
  };
  const collisionOutcomes = await Promise.all([
    openDailyChargeAttempt(collisionDeps, { ...collisionInput, reservation: seenA.row }),
    openDailyChargeAttempt(collisionDeps, { ...collisionInput, reservation: seenB.row }),
  ]);
  const collisionRows = await prisma.subscriptionCharge.count({
    where: { subscriptionId: collision.subscriptionId },
  });
  const collisionEvents = await prisma.subscriptionEvent.count({
    where: { subscriptionId: collision.subscriptionId },
  });

  check(
    'las dos pasadas leen el período sin cobro',
    seenA.row === null && seenB.row === null && seenA.blocked === false,
    { seenA, seenB },
  );
  check(
    'la colisión de reserva abre una sola sesión',
    collisionGateway.sessions.length === 1 &&
      collisionOutcomes.sort().join(',') === 'charged,skipped',
    { outcomes: collisionOutcomes, sessions: collisionGateway.sessions.length },
  );
  check(
    'la colisión deja un solo cobro y un solo evento',
    collisionRows === 1 && collisionEvents === 1,
    { rows: collisionRows, events: collisionEvents },
  );

  // 2. Dos cron simultáneos completos: una sola sesión, un solo cobro.
  const race = await seedSubscription();
  const raceGateway = buildGateway();
  const raceService = billingService(raceGateway.gateway);
  const [first, second] = await Promise.all([
    raceService.runDailyBilling(NOW),
    raceService.runDailyBilling(NOW),
  ]);

  const raceCharges = await prisma.subscriptionCharge.findMany({
    where: { subscriptionId: race.subscriptionId },
    select: { id: true, reference: true, checkoutSessionId: true },
  });
  const raceEvents = await prisma.subscriptionEvent.count({
    where: { subscriptionId: race.subscriptionId, type: 'daily_charge_opened' },
  });

  check(
    'dos ejecuciones simultáneas abren una sola sesión',
    raceGateway.sessions.length === 1,
    { sessions: raceGateway.sessions.length },
  );
  check(
    'dos ejecuciones simultáneas dejan un solo cobro',
    raceCharges.length === 1,
    { charges: raceCharges.length },
  );
  check(
    'el cobro guarda la sesión abierta',
    raceCharges[0]?.checkoutSessionId !== null,
    raceCharges[0],
  );
  check(
    'el evento daily_charge_opened se escribe una sola vez',
    raceEvents === 1,
    { events: raceEvents },
  );
  check(
    'los resúmenes de las dos ejecuciones se reparten el período',
    [first.charged, second.charged].sort().join(',') === '0,1',
    { first, second },
  );
  checkFixtureScope('dos cron simultáneos');

  // 2. Reserva muerta: el proceso cayó entre la reserva y el gateway.
  const orphan = await seedSubscription({ withPeriod: true });
  const orphanPeriod = await prisma.subscriptionPeriod.findFirst({
    where: { subscriptionId: orphan.subscriptionId },
    select: { id: true },
  });
  const orphanReference = dailyChargeReference(orphanPeriod!.id);
  const crashed = await prisma.subscriptionCharge.create({
    data: {
      subscriptionId: orphan.subscriptionId,
      periodId: orphanPeriod!.id,
      attempt: 1,
      reference: orphanReference,
      amountMinor: 49_900n,
      currency: 'COP',
      status: SubscriptionChargeStatus.pending,
      updatedAt: new Date(NOW.getTime() - DAILY_RESERVATION_LEASE_MS - 60_000),
    },
    select: { id: true },
  });

  const orphanGateway = buildGateway();
  const orphanSummary = await billingService(orphanGateway.gateway).runDailyBilling(
    NOW,
  );
  const reclaimed = await prisma.subscriptionCharge.findUnique({
    where: { id: crashed.id },
    select: { reference: true, checkoutSessionId: true },
  });
  const orphanRows = await prisma.subscriptionCharge.count({
    where: { subscriptionId: orphan.subscriptionId },
  });

  check(
    'la reserva muerta se reclama: una sola sesión',
    orphanGateway.sessions.length === 1 && orphanSummary.charged === 1,
    { sessions: orphanGateway.sessions.length, summary: orphanSummary },
  );
  check(
    'el reclamo reusa la referencia estable del primer intento',
    orphanGateway.sessions[0]?.reference === orphanReference &&
      reclaimed?.reference === orphanReference,
    { sent: orphanGateway.sessions[0]?.reference, stored: reclaimed?.reference },
  );
  check(
    'no abre un segundo cobro del período',
    orphanRows === 1,
    { charges: orphanRows },
  );
  check(
    'el intento recuperado queda vivo con su sesión',
    reclaimed?.checkoutSessionId === 'sess-1',
    reclaimed,
  );

  // 3. Fallo del gateway: intento marcado y recuperable.
  const failing = await seedSubscription();
  const failingGateway = buildGateway(1);
  const failingService = billingService(failingGateway.gateway);

  const failedSummary = await failingService.runDailyBilling(NOW);
  const failedRow = await prisma.subscriptionCharge.findFirst({
    where: { subscriptionId: failing.subscriptionId },
    select: { id: true, status: true, checkoutSessionId: true, reference: true },
  });
  const failedEvents = await prisma.subscriptionEvent.count({
    where: { subscriptionId: failing.subscriptionId, type: 'daily_charge_failed' },
  });

  check(
    'el fallo del gateway no guarda sesión',
    failingGateway.sessions.length === 0 &&
      failedRow?.checkoutSessionId === null &&
      failedSummary.withoutSession === 1,
    { summary: failedSummary, row: failedRow },
  );
  check(
    'el intento fallido queda marcado y con su evento',
    failedRow?.status === SubscriptionChargeStatus.failed && failedEvents === 1,
    { row: failedRow, events: failedEvents },
  );

  // La pasada siguiente, ya pasado el margen, lo recupera.
  const later = new Date(NOW.getTime() + DAILY_RESERVATION_LEASE_MS + 60_000);
  const retrySummary = await billingService(
    failingGateway.gateway,
    () => later,
  ).runDailyBilling(later);
  const retriedRow = await prisma.subscriptionCharge.findFirst({
    where: { subscriptionId: failing.subscriptionId },
    select: { status: true, checkoutSessionId: true },
  });
  const retriedRows = await prisma.subscriptionCharge.count({
    where: { subscriptionId: failing.subscriptionId },
  });

  check(
    'el intento fallido se recupera sin quedar bloqueado',
    failingGateway.sessions.length === 1 &&
      retrySummary.charged === 1 &&
      retriedRows === 1,
    { summary: retrySummary, charges: retriedRows },
  );
  check(
    'el intento recuperado queda pendiente con sesión',
    retriedRow?.status === SubscriptionChargeStatus.pending &&
      retriedRow?.checkoutSessionId === 'sess-1',
    retriedRow,
  );
  checkFixtureScope('fallo del gateway y recuperación');

  // 4. Revocación entre la lectura del lote y la apertura del checkout.
  const revoked = await seedSubscription({ due: false });
  const revokedGateway = buildGateway();

  // Reserva el intento como lo haría el cron…
  const revokedPeriod = await prisma.subscriptionPeriod.create({
    data: {
      subscriptionId: revoked.subscriptionId,
      startsAt: PERIOD_END,
      endsAt: new Date('2027-02-01T00:00:00.000Z'),
      dueAt: PERIOD_END,
      amountMinor: 49_900n,
      currency: 'COP',
      planId: 'basic',
      status: SubscriptionPeriodStatus.pending,
    },
    select: { id: true },
  });
  await prisma.subscriptionCharge.create({
    data: {
      subscriptionId: revoked.subscriptionId,
      periodId: revokedPeriod.id,
      attempt: 1,
      reference: dailyChargeReference(revokedPeriod.id),
      amountMinor: 49_900n,
      currency: 'COP',
      status: SubscriptionChargeStatus.pending,
    },
  });
  // …y el socio revoca antes de que la pasada abra la sesión.
  await prisma.subscription.update({
    where: { id: revoked.subscriptionId },
    data: { autoChargeRevokedAt: new Date(NOW.getTime() - 1_000) },
  });

  const reservation = await loadDailyReservation(
    prisma as unknown as PrismaService,
    revokedPeriod.id,
    NOW,
  );
  const revokedOutcome = await openDailyChargeAttempt(
    {
      prisma: prisma as unknown as PrismaService,
      config,
      logger,
      clock: () => NOW,
      gateway: revokedGateway.gateway,
    },
    {
      subscriptionId: revoked.subscriptionId,
      period: { id: revokedPeriod.id, amountMinor: 49_900n, currency: 'COP' },
      periodStart: PERIOD_END,
      reservation: reservation.row,
    },
  );

  check(
    'la revocación no abre sesión y libera el intento',
    revokedOutcome === 'withoutSession' && revokedGateway.sessions.length === 0,
    { outcome: revokedOutcome, sessions: revokedGateway.sessions.length },
  );

  // 5. Respuesta tardía del gateway sobre un cargo ya finalizado por webhook.
  const late = await seedSubscription({ due: false });
  const latePeriod = await prisma.subscriptionPeriod.create({
    data: {
      subscriptionId: late.subscriptionId,
      startsAt: PERIOD_END,
      endsAt: new Date('2027-02-01T00:00:00.000Z'),
      dueAt: PERIOD_END,
      amountMinor: 49_900n,
      currency: 'COP',
      planId: 'basic',
      status: SubscriptionPeriodStatus.pending,
    },
    select: { id: true },
  });
  const lateGateway = buildGateway(0, async () => {
    // El webhook cobra el intento mientras el gateway responde.
    await prisma.subscriptionCharge.updateMany({
      where: { periodId: latePeriod.id },
      data: {
        status: SubscriptionChargeStatus.paid,
        providerRef: `wh-${randomUUID()}`,
      },
    });
  });
  const lateOutcome = await openDailyChargeAttempt(
    {
      prisma: prisma as unknown as PrismaService,
      config,
      logger,
      clock: () => NOW,
      gateway: lateGateway.gateway,
    },
    {
      subscriptionId: late.subscriptionId,
      period: { id: latePeriod.id, amountMinor: 49_900n, currency: 'COP' },
      periodStart: PERIOD_END,
      reservation: null,
    },
  );
  const lateRow = await prisma.subscriptionCharge.findFirst({
    where: { periodId: latePeriod.id },
    select: { status: true, checkoutSessionId: true },
  });
  const lateEvents = await prisma.subscriptionEvent.count({
    where: { subscriptionId: late.subscriptionId },
  });

  check(
    'la respuesta tardía no pisa el cargo pagado por el webhook',
    lateOutcome === 'skipped' &&
      lateRow?.status === SubscriptionChargeStatus.paid &&
      lateRow?.checkoutSessionId === null &&
      lateEvents === 0,
    { outcome: lateOutcome, row: lateRow, events: lateEvents },
  );

  // 6. Respuesta tardía tras una reclamación posterior a los 15 minutos.
  const superseded = await seedSubscription({ due: false });
  const supersededPeriod = await prisma.subscriptionPeriod.create({
    data: {
      subscriptionId: superseded.subscriptionId,
      startsAt: PERIOD_END,
      endsAt: new Date('2027-02-01T00:00:00.000Z'),
      dueAt: PERIOD_END,
      amountMinor: 49_900n,
      currency: 'COP',
      planId: 'basic',
      status: SubscriptionPeriodStatus.pending,
    },
    select: { id: true },
  });
  const supersededCharge = await prisma.subscriptionCharge.create({
    data: {
      subscriptionId: superseded.subscriptionId,
      periodId: supersededPeriod.id,
      attempt: 1,
      reference: dailyChargeReference(supersededPeriod.id),
      amountMinor: 49_900n,
      currency: 'COP',
      status: SubscriptionChargeStatus.pending,
      updatedAt: new Date(NOW.getTime() - DAILY_RESERVATION_LEASE_MS - 60_000),
    },
    select: { id: true },
  });
  const laterClaim = new Date(NOW.getTime() + DAILY_RESERVATION_LEASE_MS + 60_000);
  const supersededGateway = buildGateway(0, async () => {
    // Otra pasada, pasado el margen, reclama la fila muerta mientras ésta
    // espera la respuesta del gateway.
    await prisma.subscriptionCharge.updateMany({
      where: { id: supersededCharge.id },
      data: { status: SubscriptionChargeStatus.pending, updatedAt: laterClaim },
    });
  });
  const supersededReservation = await loadDailyReservation(
    prisma as unknown as PrismaService,
    supersededPeriod.id,
    NOW,
  );
  const supersededOutcome = await openDailyChargeAttempt(
    {
      prisma: prisma as unknown as PrismaService,
      config,
      logger,
      clock: () => NOW,
      gateway: supersededGateway.gateway,
    },
    {
      subscriptionId: superseded.subscriptionId,
      period: { id: supersededPeriod.id, amountMinor: 49_900n, currency: 'COP' },
      periodStart: PERIOD_END,
      reservation: supersededReservation.row,
    },
  );
  const supersededRow = await prisma.subscriptionCharge.findUnique({
    where: { id: supersededCharge.id },
    select: { status: true, checkoutSessionId: true, updatedAt: true },
  });
  const supersededEvents = await prisma.subscriptionEvent.count({
    where: { subscriptionId: superseded.subscriptionId },
  });

  check(
    'una reclamación posterior gana sobre la respuesta tardía',
    supersededOutcome === 'skipped' &&
      supersededRow?.checkoutSessionId === null &&
      supersededRow?.updatedAt.getTime() === laterClaim.getTime() &&
      supersededEvents === 0,
    { outcome: supersededOutcome, row: supersededRow, events: supersededEvents },
  );

  // 7. Un período con un segundo intento (portal) no reabre el primero.
  const portal = await seedSubscription({ due: false });
  const portalPeriod = await prisma.subscriptionPeriod.create({
    data: {
      subscriptionId: portal.subscriptionId,
      startsAt: PERIOD_END,
      endsAt: new Date('2027-02-01T00:00:00.000Z'),
      dueAt: PERIOD_END,
      amountMinor: 49_900n,
      currency: 'COP',
      planId: 'basic',
      status: SubscriptionPeriodStatus.pending,
    },
    select: { id: true },
  });
  await prisma.subscriptionCharge.create({
    data: {
      subscriptionId: portal.subscriptionId,
      periodId: portalPeriod.id,
      attempt: 1,
      reference: dailyChargeReference(portalPeriod.id),
      amountMinor: 49_900n,
      currency: 'COP',
      status: SubscriptionChargeStatus.pending,
      updatedAt: new Date(NOW.getTime() - DAILY_RESERVATION_LEASE_MS - 60_000),
    },
  });
  await prisma.subscriptionCharge.create({
    data: {
      subscriptionId: portal.subscriptionId,
      periodId: portalPeriod.id,
      attempt: 2,
      reference: dailyChargeReference(portalPeriod.id, 2),
      amountMinor: 49_900n,
      currency: 'COP',
      status: SubscriptionChargeStatus.pending,
      checkoutSessionId: 'sess-portal',
      updatedAt: NOW,
    },
  });
  const portalGateway = buildGateway();
  const portalReservation = await loadDailyReservation(
    prisma as unknown as PrismaService,
    portalPeriod.id,
    NOW,
  );
  const portalOutcome = await openDailyChargeAttempt(
    {
      prisma: prisma as unknown as PrismaService,
      config,
      logger,
      clock: () => NOW,
      gateway: portalGateway.gateway,
    },
    {
      subscriptionId: portal.subscriptionId,
      period: { id: portalPeriod.id, amountMinor: 49_900n, currency: 'COP' },
      periodStart: PERIOD_END,
      reservation: portalReservation.row,
    },
  );
  const firstAttempt = await prisma.subscriptionCharge.findFirst({
    where: { periodId: portalPeriod.id, attempt: 1 },
    select: { checkoutSessionId: true, status: true },
  });
  const portalEvents = await prisma.subscriptionEvent.count({
    where: { subscriptionId: portal.subscriptionId },
  });

  check(
    'un segundo intento del período no reabre el primero',
    portalReservation.blocked === true &&
      portalReservation.row?.attempt === 2 &&
      portalOutcome === 'skipped' &&
      firstAttempt?.checkoutSessionId === null &&
      portalGateway.sessions.length === 0 &&
      portalEvents === 0,
    {
      blocked: portalReservation.blocked,
      row: portalReservation.row,
      outcome: portalOutcome,
      first: firstAttempt,
      sessions: portalGateway.sessions.length,
      events: portalEvents,
    },
  );

  // 8. Reclamar un intento failed lo devuelve a pending antes del gateway.
  const resumed = await seedSubscription({ due: false });
  const resumedPeriod = await prisma.subscriptionPeriod.create({
    data: {
      subscriptionId: resumed.subscriptionId,
      startsAt: PERIOD_END,
      endsAt: new Date('2027-02-01T00:00:00.000Z'),
      dueAt: PERIOD_END,
      amountMinor: 49_900n,
      currency: 'COP',
      planId: 'basic',
      status: SubscriptionPeriodStatus.pending,
    },
    select: { id: true },
  });
  await prisma.subscriptionCharge.create({
    data: {
      subscriptionId: resumed.subscriptionId,
      periodId: resumedPeriod.id,
      attempt: 1,
      reference: dailyChargeReference(resumedPeriod.id),
      amountMinor: 49_900n,
      currency: 'COP',
      status: SubscriptionChargeStatus.failed,
      updatedAt: new Date(NOW.getTime() - DAILY_RESERVATION_LEASE_MS - 60_000),
    },
  });
  let observedAtGateway: SubscriptionChargeStatus | null = null;
  const resumedGateway = buildGateway(0, async () => {
    const row = await prisma.subscriptionCharge.findFirst({
      where: { periodId: resumedPeriod.id },
      select: { status: true },
    });
    observedAtGateway = row?.status ?? null;
  });
  const resumedReservation = await loadDailyReservation(
    prisma as unknown as PrismaService,
    resumedPeriod.id,
    NOW,
  );
  const resumedOutcome = await openDailyChargeAttempt(
    {
      prisma: prisma as unknown as PrismaService,
      config,
      logger,
      clock: () => NOW,
      gateway: resumedGateway.gateway,
    },
    {
      subscriptionId: resumed.subscriptionId,
      period: { id: resumedPeriod.id, amountMinor: 49_900n, currency: 'COP' },
      periodStart: PERIOD_END,
      reservation: resumedReservation.row,
    },
  );

  check(
    'reclamar un intento failed lo deja pending antes del gateway',
    resumedOutcome === 'charged' &&
      observedAtGateway === SubscriptionChargeStatus.pending,
    { outcome: resumedOutcome, observed: observedAtGateway },
  );

  const dryRunFixture = await seedSubscription();
  const dryRunGateway = buildGateway();
  const before = await prisma.subscriptionCharge.count({
    where: { subscriptionId: dryRunFixture.subscriptionId },
  });
  const dryRunSummary = await billingService(dryRunGateway.gateway).runDailyBilling(
    NOW,
    { dryRun: true },
  );
  const after = await prisma.subscriptionCharge.count({
    where: { subscriptionId: dryRunFixture.subscriptionId },
  });

  check(
    'dry-run reporta la intención sin escribir ni abrir sesión',
    dryRunSummary.charged === 1 &&
      dryRunGateway.sessions.length === 0 &&
      before === after &&
      after === 0,
    { summary: dryRunSummary, before, after },
  );

  // Ninguna pasada del cron tocó una suscripción que no fuera del escenario.
  checkFixtureScope('cron diario');

  // Fuera del alcance: la limpieza necesita ver y borrar todo lo sembrado.
  fixtureScope.enabled = false;

  // Limpieza: las suscripciones cuelgan de la sede (cascade).
  const establishments = await prisma.establishment.findMany({
    where: {
      slug: { startsWith: 'sede-cobro-' },
      createdAt: { gte: new Date(Date.now() - 60 * 60_000) },
    },
    select: { id: true },
  });
  await prisma.establishment.deleteMany({
    where: { id: { in: establishments.map((row) => row.id) } },
  });

  // Cierre del esquema efímero: se borra si todo pasó. Si algo falló se
  // conserva (con su nombre impreso) para poder inspeccionarlo.
  await prisma.$disconnect();
  await dropEphemeralSchema(
    databaseUrl,
    schema,
    failures > 0 || process.env[KEEP_SCHEMA_ENV] === '1',
  );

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
