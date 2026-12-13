/**
 * Benchmark reproducible de las lecturas de resumen del panel (CU-DB).
 *
 * NO es una migración ni un procedimiento definitivo: siembra datos
 * sintéticos en la base efímera de una suite (`cu_bench`) y mide, con el
 * mismo Prisma que usa la API, cuántos viajes y cuánto tarda cada consulta
 * frente a una única consulta agregada ("resumen experimental").
 *
 * Medición de viajes (instrumentación real, sin literales):
 *   El `PrismaClient` se crea con `log: [{ emit: 'event', level: 'query' }]`
 *   y un listener incrementa un contador por cada sentencia que el driver
 *   envía a PostgreSQL (operaciones Prisma y `$queryRawUnsafe`/`$executeRaw`
 *   por igual). `measure()` pone el contador a cero antes de cada muestra y
 *   lo lee tras drenar la cola de eventos, así que el número de "viajes" se
 *   cuenta muestra a muestra en lugar de declararse a mano. Los `SELECT 1`
 *   que Prisma envía para validar una conexión del pool se cuentan aparte y
 *   no suman viajes. Se reportan mínimo/mediana/máximo por muestra: si
 *   difieren, el escenario no es determinista y se marca en la salida. Una
 *   función SQL invocada en un solo `SELECT` cuenta como 1 viaje aunque
 *   internamente lea varias tablas, porque el cliente hace un único envío.
 *
 * Uso (siempre a través del entorno efímero, que fija TEST_DATABASE_URL):
 *
 *   ./scripts/cu-test-env.sh up
 *   ./scripts/cu-test-env.sh suite bench
 *   ./scripts/cu-test-env.sh run bench -- npx prisma migrate deploy
 *   ./scripts/cu-test-env.sh run bench -- npx ts-node scripts/cu-bench-summary.ts all
 *
 * `suite` solo crea el esquema `cu_bench` vacío: sin el `prisma migrate
 * deploy` previo no existen tablas, enums ni la función
 * `get_booking_with_player_contact`, y el seed falla. El `migrate deploy` usa
 * el `TEST_DATABASE_URL` de la suite (mismo esquema), así que no toca otra
 * base ni otro esquema.
 *
 * Subcomandos:
 *   seed    crea/renueva los datos sintéticos (TRUNCATE de las tablas del
 *           esquema de la suite; nunca toca otra base ni otro esquema)
 *   run     mide los escenarios contra los datos ya sembrados
 *   all     seed + run
 *   clean   borra los datos sintéticos (deja el esquema y las migraciones)
 *
 * Variables (todas opcionales):
 *   CU_BENCH_ESTABLISHMENTS (40), CU_BENCH_SPACES_PER_ESTABLISHMENT (3),
 *   CU_BENCH_PLAYERS (6000), CU_BENCH_DAYS (420), CU_BENCH_SLOTS_PER_DAY (4),
 *   CU_BENCH_WARMUP (3), CU_BENCH_REPS (15),
 *   CU_BENCH_OUT (.cu-test/bench-results.json).
 *
 * El script se niega a ejecutarse si DATABASE_URL no apunta a la base de test
 * dedicada (`reservas_test`) o si el esquema no es `cu_<suite>`. A diferencia
 * del guard de los e2e, `ALLOW_NON_TEST_DATABASE=1` NO relaja esta exigencia:
 * el benchmark trunca tablas, así que solo corre sobre el destino de test.
 * Además verifica en la conexión (`current_database()`/`current_schema()`) que
 * el destino real coincide antes de truncar o sembrar.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  TEST_DATABASE_NAME,
  inspectTestDatabaseUrl,
} from '../src/config/test-database';

const REPO_ROOT = resolve(__dirname, '..');

const ESTABLISHMENTS = intEnv('CU_BENCH_ESTABLISHMENTS', 40);
const SPACES_PER_ESTABLISHMENT = intEnv('CU_BENCH_SPACES_PER_ESTABLISHMENT', 3);
const PLAYERS = intEnv('CU_BENCH_PLAYERS', 6000);
const DAYS = intEnv('CU_BENCH_DAYS', 420);
const SLOTS_PER_DAY = intEnv('CU_BENCH_SLOTS_PER_DAY', 4);
const WARMUP = intEnv('CU_BENCH_WARMUP', 3);
const REPS = intEnv('CU_BENCH_REPS', 15);
const OUT_FILE = process.env.CU_BENCH_OUT ?? resolve(REPO_ROOT, '.cu-test/bench-results.json');

// ---------------------------------------------------------------------------
// Configuración y guardas
// ---------------------------------------------------------------------------

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} debe ser un entero positivo (recibido: ${raw})`);
  }
  return value;
}

function schemaName(databaseUrl: string | undefined): string {
  if (!databaseUrl) throw new Error('DATABASE_URL no está definida.');
  const url = new URL(databaseUrl);
  return url.searchParams.get('schema') ?? 'public';
}

/** Esquemas de suite aceptados: `cu_` + minúsculas/dígitos/guion bajo. */
const BENCH_SCHEMA_PATTERN = /^cu_[a-z0-9_]{1,40}$/;

export interface BenchTarget {
  databaseUrl: string;
  databaseName: string;
  schema: string;
}

/** Cita un identificador SQL; el esquema nunca se interpola sin comillas. */
export function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** TRUNCATE acotado al esquema de la suite (nunca al `search_path` heredado). */
export function truncateSql(schema: string): string {
  const prefix = quoteIdentifier(schema);
  return `TRUNCATE TABLE ${prefix}.establishments, ${prefix}.users CASCADE`;
}

/** ANALYZE acotado al esquema: no recalcula estadísticas de otras suites. */
export function analyzeSql(schema: string): string {
  const prefix = quoteIdentifier(schema);
  const tables = ['establishments', 'users', 'spaces', 'bookings'].map(
    (table) => `${prefix}.${table}`,
  );
  return `ANALYZE ${tables.join(', ')}`;
}

/**
 * Destino del benchmark. Exige la base de test dedicada y un esquema `cu_*`:
 * `ALLOW_NON_TEST_DATABASE=1` es una salida para e2e, no para un script que
 * trunca tablas.
 */
export function resolveBenchTarget(
  env: Record<string, string | undefined> = process.env,
): BenchTarget {
  const databaseUrl = env.TEST_DATABASE_URL ?? env.DATABASE_URL;
  const inspection = inspectTestDatabaseUrl(databaseUrl, env);

  if (!inspection.allowed) {
    throw new Error(`[bench-guard] ${inspection.reason ?? 'base no permitida'}`);
  }

  if (inspection.databaseName !== TEST_DATABASE_NAME) {
    throw new Error(
      `[bench-guard] el benchmark trunca tablas y exige la base ` +
        `"${TEST_DATABASE_NAME}"; "${inspection.databaseName ?? '<desconocida>'}" no ` +
        'vale ni con ALLOW_NON_TEST_DATABASE=1.',
    );
  }

  const schema = schemaName(databaseUrl);
  if (!BENCH_SCHEMA_PATTERN.test(schema)) {
    throw new Error(
      `[bench-guard] el esquema "${schema}" no es de una suite cu_*; ` +
        'ejecuta el script con scripts/cu-test-env.sh para no tocar datos reales.',
    );
  }

  return {
    databaseUrl: databaseUrl as string,
    databaseName: inspection.databaseName,
    schema,
  };
}

/**
 * Comprueba en la conexión ya abierta que base y esquema son los del destino
 * declarado; se ejecuta antes del primer TRUNCATE/INSERT.
 */
export async function assertConnectedTarget(
  query: (sql: string) => Promise<Array<{ database: string; schema: string }>>,
  target: BenchTarget,
): Promise<void> {
  const rows = await query(
    'SELECT current_database() AS database, current_schema() AS schema',
  );
  const current = rows[0];
  if (
    current?.database !== target.databaseName ||
    current?.schema !== target.schema
  ) {
    throw new Error(
      `[bench-guard] la conexión apunta a "${current?.database ?? '?'}"."${current?.schema ?? '?'}" ` +
        `y no a "${target.databaseName}"."${target.schema}"; no se trunca nada.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Códigos públicos sintéticos
// ---------------------------------------------------------------------------

/**
 * Código público sintético del benchmark: una tupla (sede, cancha, día,
 * franja) por segmento separado por guiones.
 *
 * La concatenación es inyectiva para toda tupla válida y no recorta nada. La
 * versión anterior sumaba las dimensiones en una sola base
 * (`est * 1000000 + s * 100000 + d * 10 + h`) y la pasaba por
 * `lpad(…, 10, '0')`, que trunca cuando el número crece: `(sede 1, cancha 11)`
 * y `(sede 2, cancha 1)` producían el mismo valor (`2100000`) y el seed
 * fallaba contra el índice único `bookings_public_code_key` con 2 sedes × 11
 * canchas.
 */
export function benchPublicCode(
  establishment: number,
  space: number,
  day: number,
  slot: number,
): string {
  return `CUB-${establishment}-${space}-${day}-${slot}`;
}

/** Expresión SQL equivalente a `benchPublicCode` sobre est/s/d/h del seed. */
export function benchPublicCodeSql(): string {
  return "'CUB-' || est || '-' || s || '-' || d || '-' || h";
}

// ---------------------------------------------------------------------------
// Utilidades de medición
// ---------------------------------------------------------------------------

interface ScenarioResult {
  name: string;
  /** Viajes efectivos por muestra (sin contar pings de conexión). */
  queriesPerSample: { min: number; p50: number; max: number };
  /** `SELECT 1` de validación de conexión emitidos durante las repeticiones. */
  connectionPings: number;
  rows: number;
  warmup: number;
  reps: number;
  minMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

/**
 * Contador de sentencias enviadas a PostgreSQL. Lo incrementa el listener
 * `query` del `PrismaClient` instrumentado; `measure()` lo reinicia antes de
 * cada muestra.
 *
 * Los `SELECT 1` que Prisma manda para validar una conexión del pool no son
 * trabajo del escenario: se cuentan aparte (`pings`) en lugar de sumarse a los
 * viajes.
 */
const queryCounter = { queries: 0, pings: 0 };

function isConnectionPing(query: string): boolean {
  return /^select\s+1$/i.test(query.trim());
}

/**
 * Espera a que la cola de eventos se estabilice y devuelve el conteo de la
 * muestra. Sin esto, un evento tardío de la muestra anterior podría sumarse a
 * la siguiente y falsear el número de viajes.
 */
async function settleQueryEvents(): Promise<number> {
  let previous = -1;
  let stableTicks = 0;
  while (stableTicks < 3) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (queryCounter.queries === previous) {
      stableTicks += 1;
    } else {
      previous = queryCounter.queries;
      stableTicks = 0;
    }
  }
  return queryCounter.queries;
}

async function measure(
  name: string,
  run: () => Promise<number>,
): Promise<ScenarioResult> {
  for (let i = 0; i < WARMUP; i += 1) {
    queryCounter.queries = 0;
    queryCounter.pings = 0;
    await run();
  }

  const samples: number[] = [];
  const queries: number[] = [];
  let pings = 0;
  let rows = 0;
  for (let i = 0; i < REPS; i += 1) {
    queryCounter.queries = 0;
    queryCounter.pings = 0;
    const startedAt = process.hrtime.bigint();
    rows = await run();
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const queriesInSample = await settleQueryEvents();
    pings += queryCounter.pings;
    samples.push(elapsedMs);
    queries.push(queriesInSample);
  }

  samples.sort((a, b) => a - b);
  queries.sort((a, b) => a - b);
  return {
    name,
    queriesPerSample: {
      min: queries[0],
      p50: round(percentile(queries, 0.5)),
      max: queries[queries.length - 1],
    },
    connectionPings: pings,
    rows,
    warmup: WARMUP,
    reps: REPS,
    minMs: round(samples[0]),
    p50Ms: round(percentile(samples, 0.5)),
    p95Ms: round(percentile(samples, 0.95)),
    maxMs: round(samples[samples.length - 1]),
  };
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const position = (sorted.length - 1) * p;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

// ---------------------------------------------------------------------------
// Siembra sintética
// ---------------------------------------------------------------------------

async function seed(
  prisma: PrismaClient,
  schema: string,
): Promise<Record<string, number>> {
  const startedAt = Date.now();
  console.log(
    `[seed] ${ESTABLISHMENTS} sedes x ${SPACES_PER_ESTABLISHMENT} canchas, ` +
      `${PLAYERS} jugadores, ${DAYS} días x ${SLOTS_PER_DAY} franjas`,
  );

  // El TRUNCATE va calificado con el esquema verificado: no depende del
  // `search_path` ni puede alcanzar tablas de otra suite por accidente.
  await prisma.$executeRawUnsafe(truncateSql(schema));

  await prisma.$executeRawUnsafe(`
    INSERT INTO establishments (id, name, slug, city, status, currency, timezone, created_at, updated_at)
    SELECT
      md5('cu-est-' || g)::uuid,
      'Sede ' || g,
      'cu-est-' || g,
      (ARRAY['Bogota','Medellin','Cali','Barranquilla','Cartagena','Bucaramanga',
             'Pereira','Santa Marta','Manizales','Cucuta','Ibague','Villavicencio'])[1 + ((g - 1) % 12)],
      'active'::"EstablishmentStatus",
      'COP',
      'America/Bogota',
      now(),
      now()
    FROM generate_series(1, ${ESTABLISHMENTS}) AS g
  `);

  await prisma.$executeRawUnsafe(`
    INSERT INTO users (id, email, status, created_at, updated_at)
    SELECT
      md5('cu-usr-' || g)::uuid,
      'cu-player-' || g || '@bench.local',
      'active'::"UserStatus",
      now(),
      now()
    FROM generate_series(1, ${PLAYERS}) AS g
  `);

  await prisma.$executeRawUnsafe(`
    INSERT INTO spaces (id, establishment_id, name, slug, status, created_at, updated_at)
    SELECT
      md5('cu-sp-' || est || '-' || s)::uuid,
      md5('cu-est-' || est)::uuid,
      'Cancha ' || s,
      'cancha-' || s,
      'active'::"SpaceStatus",
      now(),
      now()
    FROM generate_series(1, ${ESTABLISHMENTS}) AS est,
         generate_series(1, ${SPACES_PER_ESTABLISHMENT}) AS s
  `);

  await prisma.$executeRawUnsafe(`
    WITH slots AS (
      SELECT est, s, d, h
      FROM generate_series(1, ${ESTABLISHMENTS}) AS est,
           generate_series(1, ${SPACES_PER_ESTABLISHMENT}) AS s,
           generate_series(0, ${DAYS - 1}) AS d,
           generate_series(0, ${SLOTS_PER_DAY - 1}) AS h
    ), shaped AS (
      SELECT
        est, s, d, h,
        date_trunc('month', now()) - interval '13 months'
          + (d || ' days')::interval
          + ((8 + h * 3) || ' hours')::interval AS starts_at,
        ((est * 7 + d * 13 + s * 11 + h * 3) % 100) AS bucket
      FROM slots
    )
    INSERT INTO bookings (
      id, public_code, establishment_id, space_id, player_id, created_by_user_id,
      starts_at, ends_at, status, payment_method, total_minor, currency,
      expires_at, created_at, updated_at
    )
    SELECT
      md5('cu-bk-' || est || '-' || s || '-' || d || '-' || h)::uuid,
      ${benchPublicCodeSql()},
      md5('cu-est-' || est)::uuid,
      md5('cu-sp-' || est || '-' || s)::uuid,
      md5('cu-usr-' || (1 + ((est * 31 + d * 7 + s * 11 + h) % ${PLAYERS})))::uuid,
      md5('cu-usr-' || (1 + ((est * 31 + d * 7 + s * 11 + h) % ${PLAYERS})))::uuid,
      starts_at,
      starts_at + interval '1 hour',
      (CASE
         WHEN bucket < 62 THEN 'completed'
         WHEN bucket < 72 THEN 'confirmed'
         WHEN bucket < 80 THEN 'checked_in'
         WHEN bucket < 88 THEN 'no_show'
         WHEN bucket < 94 THEN 'cancelled'
         WHEN bucket < 97 THEN 'expired'
         ELSE 'pending_payment'
       END)::"BookingStatus",
      (CASE bucket % 3 WHEN 0 THEN 'cash' WHEN 1 THEN 'transfer' ELSE 'card' END)::"PaymentMethod",
      (1 + bucket % 9) * 50000,
      'COP',
      CASE WHEN bucket >= 97 THEN starts_at - interval '2 hours' ELSE NULL END,
      starts_at - interval '2 days',
      starts_at - interval '2 days'
    FROM shaped
  `);

  await prisma.$executeRawUnsafe(analyzeSql(schema));

  const [{ bookings }] = await prisma.$queryRawUnsafe<{ bookings: bigint }[]>(
    'SELECT count(*)::bigint AS bookings FROM bookings',
  );

  console.log(
    `[seed] ${Number(bookings)} reservas en ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
  );

  return {
    establishments: ESTABLISHMENTS,
    spaces: ESTABLISHMENTS * SPACES_PER_ESTABLISHMENT,
    players: PLAYERS,
    bookings: Number(bookings),
    days: DAYS,
    slotsPerDay: SLOTS_PER_DAY,
  };
}

// ---------------------------------------------------------------------------
// "Resumen experimental": función SQL creada solo en el esquema de la suite
// ---------------------------------------------------------------------------

async function ensureSummaryFunction(
  prisma: PrismaClient,
  schema: string,
): Promise<void> {
  const fn = `${quoteIdentifier(schema)}.cu_bench_month_summary`;
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION ${fn}(p_from timestamptz, p_to timestamptz)
    RETURNS jsonb
    LANGUAGE sql
    STABLE
    AS $$
      WITH period AS (
        SELECT * FROM bookings WHERE starts_at >= p_from AND starts_at < p_to
      ), status_counts AS (
        SELECT status::text AS status, count(*)::int AS n
        FROM period GROUP BY status
      ), revenue AS (
        SELECT coalesce(sum(total_minor), 0)::text AS revenue_minor
        FROM period
        WHERE status IN ('confirmed','checked_in','completed','no_show')
      ), top AS (
        SELECT e.id, e.name, count(*)::int AS bookings,
               coalesce(sum(b.total_minor) FILTER (
                 WHERE b.status IN ('confirmed','checked_in','completed','no_show')
               ), 0) AS revenue_minor
        FROM period b
        JOIN establishments e ON e.id = b.establishment_id
        GROUP BY e.id, e.name
        ORDER BY bookings DESC, revenue_minor DESC, e.name ASC, e.id ASC
        LIMIT 5
      ), top_json AS (
        SELECT id, name, bookings, revenue_minor::text AS revenue_minor FROM top
      ), recent AS (
        SELECT b.id, b.public_code, b.status::text AS status,
               b.starts_at, b.created_at, b.total_minor::text AS total_minor,
               b.currency, e.id AS establishment_id, e.name AS establishment_name,
               s.id AS space_id, s.name AS space_name,
               u.id AS player_id, p.display_name AS player_name
        FROM bookings b
        JOIN establishments e ON e.id = b.establishment_id
        JOIN spaces s ON s.id = b.space_id
        JOIN users u ON u.id = b.player_id
        LEFT JOIN profiles p ON p.user_id = u.id
        ORDER BY b.created_at DESC, b.id DESC
        LIMIT 10
      )
      SELECT jsonb_build_object(
        'bookingsPeriod', (SELECT count(*)::int FROM period),
        'today', (
          SELECT count(*)::int FROM bookings
          WHERE starts_at >= date_trunc('day', now() AT TIME ZONE 'America/Bogota')
                                AT TIME ZONE 'America/Bogota'
            AND starts_at <  (date_trunc('day', now() AT TIME ZONE 'America/Bogota')
                                AT TIME ZONE 'America/Bogota') + interval '1 day'
        ),
        'byStatus', (SELECT coalesce(jsonb_object_agg(status, n), '{}'::jsonb) FROM status_counts),
        'revenueMinor', (SELECT revenue_minor FROM revenue),
        'currency', 'COP',
        'topEstablishments', (SELECT coalesce(jsonb_agg(to_jsonb(top_json)), '[]'::jsonb) FROM top_json),
        'recentBookings', (SELECT coalesce(jsonb_agg(to_jsonb(recent)), '[]'::jsonb) FROM recent),
        'establishments', (SELECT count(*)::int FROM establishments),
        'users', (SELECT count(*)::int FROM users)
      )
    $$
  `);
}

// ---------------------------------------------------------------------------
// Listado por ciudad: SQL agregado por sede y paridad con Prisma
// ---------------------------------------------------------------------------

/**
 * Listado por ciudad con las relaciones sumadas POR SEDE antes de unir.
 *
 * `spaces` y `bookings` se agregan en subconsultas por `establishment_id`, así
 * que cada reserva cuenta una vez. Unir `spaces` y `bookings` directamente a
 * `establishments` multiplica las filas (canchas × reservas) y `count(b.id)`
 * devolvía las reservas tantas veces como canchas tuviera la sede: con tres
 * canchas y una reserva reportaba 3 reservas.
 */
export function cityListingSql(): string {
  return `SELECT coalesce(e.city, '(sin ciudad)') AS city,
                count(*)::int AS establishments,
                coalesce(sum(sp.spaces), 0)::int AS spaces,
                coalesce(sum(bk.bookings), 0)::int AS bookings
           FROM establishments e
           LEFT JOIN (
             SELECT establishment_id, count(*)::int AS spaces
               FROM spaces
              GROUP BY establishment_id
           ) sp ON sp.establishment_id = e.id
           LEFT JOIN (
             SELECT establishment_id, count(*)::int AS bookings
               FROM bookings
              GROUP BY establishment_id
           ) bk ON bk.establishment_id = e.id
          GROUP BY coalesce(e.city, '(sin ciudad)')
          ORDER BY bookings DESC, city ASC`;
}

export interface CityCount {
  city: string;
  establishments: number;
  spaces: number;
  bookings: number;
}

export type CityCountField = 'establishments' | 'spaces' | 'bookings';

export interface CityCountMismatch {
  city: string;
  field: CityCountField;
  prisma: number;
  sql: number;
}

const CITY_COUNT_FIELDS: readonly CityCountField[] = [
  'establishments',
  'spaces',
  'bookings',
];

/**
 * Diferencias entre los conteos que calcula Prisma (`_count` por sede, sumado
 * en memoria por ciudad) y los del SQL agregado. Devuelve `[]` solo si
 * coinciden ciudad por ciudad en las tres columnas; una ciudad presente en un
 * lado y ausente en el otro cuenta como diferencia con 0.
 */
export function diffCityCounts(
  prismaRows: readonly CityCount[],
  sqlRows: readonly CityCount[],
): CityCountMismatch[] {
  const prismaByCity = new Map(prismaRows.map((row) => [row.city, row]));
  const sqlByCity = new Map(sqlRows.map((row) => [row.city, row]));
  const cities = [...new Set([...prismaByCity.keys(), ...sqlByCity.keys()])].sort();

  const mismatches: CityCountMismatch[] = [];
  for (const city of cities) {
    const fromPrisma = prismaByCity.get(city);
    const fromSql = sqlByCity.get(city);
    for (const field of CITY_COUNT_FIELDS) {
      const prisma = fromPrisma?.[field] ?? 0;
      const sql = fromSql?.[field] ?? 0;
      if (prisma !== sql) mismatches.push({ city, field, prisma, sql });
    }
  }
  return mismatches;
}

/** Conteos por ciudad con Prisma: `_count` de relaciones por sede. */
async function prismaCityCounts(prisma: PrismaClient): Promise<CityCount[]> {
  const rows = await prisma.establishment.findMany({
    select: {
      city: true,
      _count: { select: { spaces: true, bookings: true } },
    },
  });
  const byCity = new Map<string, CityCount>();
  for (const row of rows) {
    const city = row.city ?? '(sin ciudad)';
    const current = byCity.get(city) ?? {
      city,
      establishments: 0,
      spaces: 0,
      bookings: 0,
    };
    current.establishments += 1;
    current.spaces += row._count.spaces;
    current.bookings += row._count.bookings;
    byCity.set(city, current);
  }
  return [...byCity.values()];
}

/** Conteos por ciudad con el SQL agregado por sede. */
async function sqlCityCounts(prisma: PrismaClient): Promise<CityCount[]> {
  return prisma.$queryRawUnsafe<CityCount[]>(cityListingSql());
}

// ---------------------------------------------------------------------------
// Escenarios
// ---------------------------------------------------------------------------

interface MonthWindow {
  from: Date;
  to: Date;
}

function currentMonthWindow(): MonthWindow {
  const now = new Date();
  const from = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 5, 0, 0),
  );
  const to = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 5, 0, 0),
  );
  return { from, to };
}

/** Rango UTC del día local de Bogotá (UTC-5, sin horario de verano). */
function bogotaDayWindow(): { start: Date; end: Date; date: string } {
  const now = new Date();
  const local = new Date(now.getTime() - 5 * 60 * 60 * 1000);
  const date = local.toISOString().slice(0, 10);
  const start = new Date(`${date}T00:00:00-05:00`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end, date };
}

async function runScenarios(
  prisma: PrismaClient,
  schema: string,
): Promise<{
  results: ScenarioResult[];
  plans: Record<string, unknown>;
  checks: { cityParity: { cities: number; mismatches: CityCountMismatch[] } };
}> {
  const month = currentMonthWindow();
  const day = bogotaDayWindow();
  const results: ScenarioResult[] = [];
  const plans: Record<string, unknown> = {};

  const revenueStatuses = [
    'confirmed',
    'checked_in',
    'completed',
    'no_show',
  ] as const;

  const sampleEstablishment = await prisma.establishment.findFirstOrThrow({
    select: { id: true },
    orderBy: { slug: 'asc' },
  });
  const sampleBooking = await prisma.booking.findFirstOrThrow({
    where: { establishmentId: sampleEstablishment.id },
    select: { id: true, playerId: true },
    orderBy: { startsAt: 'desc' },
  });

  // 1) Resumen mensual: equivalente a DashboardService (8 consultas en
  //    Promise.all + 1 para nombres de sedes) ------------------------------
  results.push(
    await measure('resumen_mensual_prisma', async () => {
      const periodWhere: Prisma.BookingWhereInput = {
        startsAt: { gte: month.from, lt: month.to },
      };
      const revenueWhere: Prisma.BookingWhereInput = {
        ...periodWhere,
        status: { in: [...revenueStatuses] },
      };

      const [
        establishmentRows,
        userRows,
        bookingStatusRows,
        todayCount,
        revenueSum,
        topCountRows,
        topRevenueRows,
        recentRows,
      ] = await Promise.all([
        prisma.establishment.groupBy({
          by: ['status'],
          _count: { _all: true },
        }),
        prisma.user.groupBy({ by: ['status'], _count: { _all: true } }),
        prisma.booking.groupBy({
          by: ['status'],
          where: periodWhere,
          _count: { _all: true },
        }),
        prisma.booking.count({
          where: { startsAt: { gte: day.start, lt: day.end } },
        }),
        prisma.booking.aggregate({
          where: revenueWhere,
          _sum: { totalMinor: true },
        }),
        prisma.booking.groupBy({
          by: ['establishmentId'],
          where: periodWhere,
          _count: { _all: true },
        }),
        prisma.booking.groupBy({
          by: ['establishmentId'],
          where: revenueWhere,
          _sum: { totalMinor: true },
        }),
        prisma.booking.findMany({
          select: {
            id: true,
            publicCode: true,
            status: true,
            startsAt: true,
            createdAt: true,
            totalMinor: true,
            currency: true,
            establishment: { select: { id: true, name: true } },
            space: { select: { id: true, name: true } },
            player: {
              select: {
                id: true,
                profile: { select: { displayName: true } },
              },
            },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 10,
        }),
      ]);

      const topIds = topCountRows.map((row) => row.establishmentId);
      const names = await prisma.establishment.findMany({
        where: { id: { in: topIds } },
        select: { id: true, name: true },
      });

      const byStatus: Record<string, number> = {};
      for (const row of bookingStatusRows) {
        byStatus[row.status] = row._count._all;
      }

      return (
        establishmentRows.length +
        userRows.length +
        bookingStatusRows.length +
        todayCount +
        Number(revenueSum._sum.totalMinor ?? 0n) +
        topCountRows.length +
        topRevenueRows.length +
        recentRows.length +
        names.length
      );
    }),
  );

  // 2) Resumen mensual: una función experimental (un solo SELECT) ----------
  await ensureSummaryFunction(prisma, schema);
  const summaryFunction = `${quoteIdentifier(schema)}.cu_bench_month_summary`;
  results.push(
    await measure('resumen_mensual_funcion', async () => {
      const rows = await prisma.$queryRawUnsafe<{ summary: unknown }[]>(
        `SELECT ${summaryFunction}($1::timestamptz, $2::timestamptz) AS summary`,
        month.from,
        month.to,
      );
      return rows.length;
    }),
  );

  // 3) Ranking clientes fieles: dos consultas (CustomersService) ------------
  results.push(
    await measure('clientes_fieles_prisma', async () => {
      const groups = await prisma.booking.groupBy({
        by: ['playerId'],
        where: { establishmentId: sampleEstablishment.id },
        _count: { _all: true },
        _max: { startsAt: true },
        orderBy: { playerId: 'asc' },
        take: 50,
      });
      const users = await prisma.user.findMany({
        where: { id: { in: groups.map((group) => group.playerId) } },
        select: {
          id: true,
          email: true,
          profile: { select: { displayName: true, phone: true } },
        },
      });
      return groups.length + users.length;
    }),
  );

  // 4) Ranking clientes fieles por reservas: una consulta (propuesta) ------
  results.push(
    await measure('clientes_fieles_ranking_sql', async () => {
      const rows = await prisma.$queryRawUnsafe<unknown[]>(
        `SELECT u.id, p.display_name, u.email, p.phone,
                count(*)::int AS bookings_count,
                max(b.starts_at) AS last_booking_at
           FROM bookings b
           JOIN users u ON u.id = b.player_id
           LEFT JOIN profiles p ON p.user_id = u.id
          WHERE b.establishment_id = $1::uuid
          GROUP BY u.id, p.display_name, u.email, p.phone
          ORDER BY bookings_count DESC, last_booking_at DESC, u.id ASC
          LIMIT 50`,
        sampleEstablishment.id,
      );
      return rows.length;
    }),
  );

  // 5) Listado de reservas del tenant: una consulta -----------------------
  results.push(
    await measure('listado_reservas_tenant', async () => {
      const rows = await prisma.booking.findMany({
        where: { establishmentId: sampleEstablishment.id },
        select: {
          id: true,
          publicCode: true,
          status: true,
          startsAt: true,
          endsAt: true,
          totalMinor: true,
          currency: true,
          paymentMethod: true,
          player: { select: { id: true, profile: { select: { displayName: true } } } },
          space: { select: { id: true, name: true } },
        },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        take: 51,
      });
      return rows.length;
    }),
  );

  // 6) Detalle con contacto: función SQL + re-chequeo de visibilidad -------
  results.push(
    await measure('detalle_reserva_contacto', async () => {
      const rows = await prisma.$queryRawUnsafe<unknown[]>(
        'SELECT * FROM get_booking_with_player_contact($1::uuid, $2::uuid)',
        sampleEstablishment.id,
        sampleBooking.id,
      );
      const visible = await prisma.booking.findFirst({
        where: {
          id: sampleBooking.id,
          establishmentId: sampleEstablishment.id,
        },
        select: { id: true },
      });
      return rows.length + (visible ? 1 : 0);
    }),
  );

  // 7) Cierre de día: sede + reservas del día (patrón actual) --------------
  results.push(
    await measure('cierre_dia_prisma', async () => {
      const establishment = await prisma.establishment.findUnique({
        where: { id: sampleEstablishment.id },
        select: { timezone: true, currency: true },
      });
      if (!establishment) throw new Error('sede de muestra no encontrada');
      const rows = await prisma.booking.findMany({
        where: {
          establishmentId: sampleEstablishment.id,
          startsAt: { gte: day.start, lt: day.end },
        },
        select: { spaceId: true, status: true, totalMinor: true },
      });
      return rows.length;
    }),
  );

  // 8) Cierre de día: agregado por cancha (propuesta) ---------------------
  results.push(
    await measure('cierre_dia_agregado_sql', async () => {
      const rows = await prisma.$queryRawUnsafe<unknown[]>(
        `SELECT space_id,
                count(*) FILTER (WHERE status IN ('confirmed','checked_in','completed','no_show'))::int AS bookings_count,
                count(*) FILTER (WHERE status = 'no_show')::int AS no_show_count,
                count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_count,
                coalesce(sum(total_minor) FILTER (
                  WHERE status IN ('confirmed','checked_in','completed','no_show')
                ), 0)::text AS total_minor
           FROM bookings
          WHERE establishment_id = $1::uuid
            AND starts_at >= $2::timestamptz
            AND starts_at <  $3::timestamptz
          GROUP BY space_id
          ORDER BY space_id`,
        sampleEstablishment.id,
        day.start,
        day.end,
      );
      return rows.length;
    }),
  );

  // 9) Consolidado maestro: dos consultas por sede (bucle ingenuo) --------
  const establishmentIds = await prisma.establishment.findMany({
    select: { id: true },
    orderBy: { slug: 'asc' },
  });
  results.push(
    await measure(
      'consolidado_maestro_bucle',
      async () => {
        let rows = 0;
        for (const establishment of establishmentIds) {
          const counts = await prisma.booking.groupBy({
            by: ['status'],
            where: {
              establishmentId: establishment.id,
              startsAt: { gte: month.from, lt: month.to },
            },
            _count: { _all: true },
          });
          const revenue = await prisma.booking.aggregate({
            where: {
              establishmentId: establishment.id,
              startsAt: { gte: month.from, lt: month.to },
              status: { in: [...revenueStatuses] },
            },
            _sum: { totalMinor: true },
          });
          rows += counts.length + Number(revenue._sum.totalMinor ?? 0n);
        }
        return rows;
      },
    ),
  );

  // 10) Consolidado maestro: agregado por sede (propuesta) ----------------
  results.push(
    await measure('consolidado_maestro_sql', async () => {
      const rows = await prisma.$queryRawUnsafe<unknown[]>(
        `SELECT e.id, e.name, e.city,
                count(*)::int AS bookings,
                count(*) FILTER (WHERE b.status = 'completed')::int AS completed,
                count(*) FILTER (WHERE b.status = 'no_show')::int AS no_show,
                count(*) FILTER (WHERE b.status = 'cancelled')::int AS cancelled,
                coalesce(sum(b.total_minor) FILTER (
                  WHERE b.status IN ('confirmed','checked_in','completed','no_show')
                ), 0)::text AS revenue_minor
           FROM bookings b
           JOIN establishments e ON e.id = b.establishment_id
          WHERE b.starts_at >= $1::timestamptz
            AND b.starts_at <  $2::timestamptz
          GROUP BY e.id, e.name, e.city
          ORDER BY bookings DESC, e.name ASC`,
        month.from,
        month.to,
      );
      return rows.length;
    }),
  );

  // 11) Listado por ciudad: Prisma + agrupación en memoria ----------------
  results.push(
    await measure('listado_ciudad_prisma', async () => {
      const rows = await prismaCityCounts(prisma);
      return rows.length;
    }),
  );

  // 12) Listado por ciudad: agregado SQL por sede (sin fan-out) -----------
  results.push(
    await measure('listado_ciudad_sql', async () => {
      const rows = await sqlCityCounts(prisma);
      return rows.length;
    }),
  );

  // Paridad de conteos por ciudad: el SQL agregado debe coincidir con el
  // `_count` de Prisma en las tres columnas. Si no coincide, los tiempos del
  // escenario no valen (mide otra cosa) y la corrida falla aquí.
  const prismaCities = await prismaCityCounts(prisma);
  const sqlCities = await sqlCityCounts(prisma);
  const cityMismatches = diffCityCounts(prismaCities, sqlCities);
  if (cityMismatches.length > 0) {
    throw new Error(
      '[parity] el listado por ciudad no coincide con Prisma: ' +
        cityMismatches
          .map(
            (mismatch) =>
              `${mismatch.city}.${mismatch.field} prisma=${mismatch.prisma} sql=${mismatch.sql}`,
          )
          .join('; '),
    );
  }
  console.log(
    `[parity] listado por ciudad: ${sqlCities.length} ciudades, conteos Prisma = SQL`,
  );

  // Planes de las consultas propuestas (EXPLAIN ANALYZE, sin medir tiempo).
  const explainTargets: Record<string, { text: string; params: unknown[] }> = {
    resumen_mensual_sql: {
      text: `SELECT status, count(*), coalesce(sum(total_minor),0)
               FROM bookings
              WHERE starts_at >= $1::timestamptz AND starts_at < $2::timestamptz
              GROUP BY status`,
      params: [month.from, month.to],
    },
    resumen_mensual_funcion: {
      text: `SELECT ${summaryFunction}($1::timestamptz, $2::timestamptz)`,
      params: [month.from, month.to],
    },
    clientes_fieles_ranking_sql: {
      text: `SELECT b.player_id, count(*)
               FROM bookings b
              WHERE b.establishment_id = $1::uuid
              GROUP BY b.player_id
              ORDER BY count(*) DESC
              LIMIT 50`,
      params: [sampleEstablishment.id],
    },
    listado_reservas_tenant: {
      text: `SELECT id FROM bookings
              WHERE establishment_id = $1::uuid
              ORDER BY starts_at ASC, id ASC
              LIMIT 51`,
      params: [sampleEstablishment.id],
    },
    cierre_dia_agregado_sql: {
      text: `SELECT space_id, count(*), sum(total_minor)
               FROM bookings
              WHERE establishment_id = $1::uuid
                AND starts_at >= $2::timestamptz AND starts_at < $3::timestamptz
              GROUP BY space_id`,
      params: [sampleEstablishment.id, day.start, day.end],
    },
    consolidado_maestro_sql: {
      text: `SELECT establishment_id, status, count(*), sum(total_minor)
               FROM bookings
              WHERE starts_at >= $1::timestamptz AND starts_at < $2::timestamptz
              GROUP BY establishment_id, status`,
      params: [month.from, month.to],
    },
    listado_ciudad_sql: {
      text: cityListingSql(),
      params: [],
    },
  };

  for (const [name, target] of Object.entries(explainTargets)) {
    try {
      const rows = await prisma.$queryRawUnsafe<{ 'QUERY PLAN'?: unknown }[]>(
        `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${target.text}`,
        ...target.params,
      );
      const plan = rows[0]?.['QUERY PLAN'];
      const parsed = Array.isArray(plan) ? plan[0] : plan;
      const root = (parsed as { Plan?: Record<string, unknown>; 'Execution Time'?: number } | undefined)?.Plan;
      plans[name] = {
        executionTimeMs: round(
          Number((parsed as { 'Execution Time'?: number } | undefined)?.['Execution Time'] ?? 0),
        ),
        planRows: Number(root?.['Plan Rows'] ?? 0),
        sharedHitBlocks: Number(root?.['Shared Hit Blocks'] ?? 0),
        sharedReadBlocks: Number(root?.['Shared Read Blocks'] ?? 0),
      };
    } catch (error) {
      plans[name] = { error: error instanceof Error ? error.message : String(error) };
    }
  }

  return {
    results,
    plans,
    checks: {
      cityParity: { cities: sqlCities.length, mismatches: cityMismatches },
    },
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function formatQueries(result: ScenarioResult): string {
  const { min, p50, max } = result.queriesPerSample;
  if (min === max) return String(min);
  return `${min}/${round(p50)}/${max}`;
}

function printTable(results: readonly ScenarioResult[]): void {
  const unstable = results.filter(
    (result) => result.queriesPerSample.min !== result.queriesPerSample.max,
  );
  const pings = results.reduce(
    (total, result) => total + result.connectionPings,
    0,
  );

  console.log('');
  console.log(
    'escenario'.padEnd(30) +
      'viajes'.padStart(10) +
      'p50 ms'.padStart(9) +
      'p95 ms'.padStart(9) +
      'filas'.padStart(8),
  );
  console.log('-'.repeat(66));
  for (const result of results) {
    console.log(
      result.name.padEnd(30) +
        formatQueries(result).padStart(10) +
        result.p50Ms.toFixed(2).padStart(9) +
        result.p95Ms.toFixed(2).padStart(9) +
        String(result.rows).padStart(8),
    );
  }
  if (unstable.length > 0) {
    console.log('');
    console.log(
      `aviso: consultas por muestra inestables en ${unstable
        .map((result) => result.name)
        .join(', ')} (se muestra min/mediana/máx)`,
    );
  }
  if (pings > 0) {
    console.log(
      `pings de conexión (SELECT 1, fuera del conteo de viajes): ${pings}`,
    );
  }
  console.log('');
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'all';
  const target = resolveBenchTarget();

  const prisma = new PrismaClient({
    datasourceUrl: target.databaseUrl,
    // Instrumentación real: un evento por sentencia enviada a PostgreSQL.
    log: [{ emit: 'event', level: 'query' }],
  });
  prisma.$on('query', (event: { query: string }) => {
    if (isConnectionPing(event.query)) {
      queryCounter.pings += 1;
      return;
    }
    queryCounter.queries += 1;
  });
  try {
    // Verifica el destino real antes de cualquier TRUNCATE/INSERT.
    await assertConnectedTarget(
      (sql) => prisma.$queryRawUnsafe(sql),
      target,
    );

    if (command === 'clean') {
      await prisma.$executeRawUnsafe(truncateSql(target.schema));
      console.log(`[clean] datos sintéticos eliminados de ${target.schema}`);
      return;
    }

    if (command !== 'seed' && command !== 'run' && command !== 'all') {
      throw new Error(`subcomando desconocido: ${command} (usa seed|run|all|clean)`);
    }

    let volumes: Record<string, number> | undefined;
    if (command === 'seed' || command === 'all') {
      volumes = await seed(prisma, target.schema);
    }

    if (command === 'run' || command === 'all') {
      const startedAt = Date.now();
      const { results, plans, checks } = await runScenarios(prisma, target.schema);

      const payload = {
        generatedAt: new Date().toISOString(),
        database: target.databaseName,
        schema: target.schema,
        node: process.version,
        volumes: volumes ?? {
          establishments: ESTABLISHMENTS,
          spaces: ESTABLISHMENTS * SPACES_PER_ESTABLISHMENT,
          players: PLAYERS,
          days: DAYS,
          slotsPerDay: SLOTS_PER_DAY,
        },
        warmup: WARMUP,
        reps: REPS,
        instrumentation: {
          roundTrips: 'query events del PrismaClient (log level "query")',
          perSample: 'sentencias por repetición medida: min/p50/max',
          connectionPings: 'SELECT 1 de validación de conexión, excluidos de los viajes',
        },
        scenarios: results,
        plans,
        checks,
      };

      mkdirSync(dirname(OUT_FILE), { recursive: true });
      writeFileSync(OUT_FILE, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

      printTable(results);
      console.log(
        `resultados: ${OUT_FILE} (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`,
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
