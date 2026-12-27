import { Test, type TestingModule } from '@nestjs/testing';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PrismaService } from '@/prisma/prisma.service';
import { REPO_ROOT } from '../../repo-root';

/**
 * Regresión del arranque del comando diario de suscripciones.
 *
 * `scripts/subscriptions-daily.ts` arrancaba `AppModule` y con él los cuatro
 * trabajadores de reservas (avisos, caducidad, recordatorios, reintentos),
 * cuyos `onModuleInit` programan temporizadores que pueden escribir o despachar
 * mientras se corre un `--dry-run` que promete no tocar nada. Estas pruebas
 * ejercitan el contexto mínimo real (`SubscriptionsDailyModule`): sin esos
 * trabajadores, sin temporizadores programados —también al avanzar el reloj— y
 * sin una sola escritura en simulación, mientras el camino normal sigue
 * escribiendo lo que debe.
 */

const SUBSCRIPTION_ID = '0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b';
const ESTABLISHMENT_ID = '7c9e2a10-3b4d-4f6a-8e1c-2d3f4a5b6c7d';
const NOW = new Date('2026-12-17T00:00:00.000Z');

const SAVED_ENV: Record<string, string | undefined> = {};

function setEnv(key: string, value: string): void {
  SAVED_ENV[key] = process.env[key];
  process.env[key] = value;
}

// Antes de importar el módulo: `ConfigModule.forRoot` valida el entorno en el
// momento en que se evalúa el archivo del módulo, igual que `AppModule`.
setEnv('NODE_ENV', 'test');
setEnv('DATABASE_URL', 'postgresql://user:***@127.0.0.1:5432/reservas_test');
setEnv('JWT_ACCESS_SECRET', 'x'.repeat(32));
setEnv('PII_HASH_SECRET', 'y'.repeat(16));
setEnv('LOG_LEVEL', 'silent');

type PrismaCall = { model: string; method: string };

interface PrismaFake {
  client: Record<string, unknown>;
  calls: PrismaCall[];
  writes(): PrismaCall[];
}

const WRITE_METHODS = new Set([
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'upsert',
  'delete',
  'deleteMany',
  '$executeRaw',
  '$executeRawUnsafe',
]);

/**
 * Cliente Prisma mínimo que anota cada acceso `modelo.metodo` y devuelve
 * respuestas vacías, salvo las filas vencidas de la primera lectura.
 */
function createPrismaFake(rows: readonly Record<string, unknown>[]): PrismaFake {
  const calls: PrismaCall[] = [];
  let pending = [...rows];

  const resultFor = (model: string, method: string): unknown => {
    switch (method) {
      case 'findMany':
        if (model === 'subscription') {
          const page = pending;
          pending = [];
          return page;
        }
        return [];
      case 'updateMany':
        return { count: 1 };
      case 'update':
        return { id: ESTABLISHMENT_ID };
      case 'create':
      case 'createMany':
        return { id: `created-${model}`, count: 1 };
      case 'count':
        return 0;
      default:
        return null;
    }
  };

  const model = (name: string): Record<string, unknown> =>
    new Proxy(
      {},
      {
        get: (_target, property) => {
          if (typeof property !== 'string') return undefined;
          return () => {
            calls.push({ model: name, method: property });
            return resultFor(name, property);
          };
        },
      },
    );

  const client: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_target, property) => {
        if (typeof property !== 'string') return undefined;
        if (property === 'then') return undefined;
        if (property === '$transaction') {
          return (arg: unknown): unknown => {
            calls.push({ model: '$transaction', method: '$transaction' });
            return typeof arg === 'function'
              ? (arg as (tx: unknown) => unknown)(client)
              : Promise.all(arg as Promise<unknown>[]);
          };
        }
        if (property === '$connect' || property === '$disconnect') {
          return async (): Promise<void> => {};
        }
        return model(property);
      },
    },
  );

  return {
    client,
    calls,
    writes: () =>
      calls.filter(
        (call) =>
          WRITE_METHODS.has(call.method) || call.model.startsWith('$'),
      ),
  };
}

function dueRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: SUBSCRIPTION_ID,
    establishmentId: ESTABLISHMENT_ID,
    planId: 'basic',
    periodicity: 'monthly',
    priceMinor: 49_900n,
    currency: 'COP',
    nextChargeAt: new Date('2026-12-01T00:00:00.000Z'),
    currentPeriodEnd: new Date('2026-12-01T00:00:00.000Z'),
    pendingPlanId: null,
    pendingPlanEffectiveAt: null,
    cancelAtPeriodEnd: true,
    autoRenew: false,
    autoChargeConsentAt: null,
    autoChargeRevokedAt: null,
    ...overrides,
  };
}

type CommandModule = typeof import(
  '@/modules/subscriptions/subscriptions-daily.command'
);

describe('subscriptions daily: contexto mínimo de facturación', () => {
  let prisma: PrismaFake;
  let app: TestingModule | undefined;
  let runSubscriptionsDaily: CommandModule['runSubscriptionsDaily'];

  beforeAll(async () => {
    const command = await import(
      '@/modules/subscriptions/subscriptions-daily.command'
    );
    runSubscriptionsDaily = command.runSubscriptionsDaily;
  });

  beforeEach(() => {
    jest.useFakeTimers({
      now: NOW,
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
  });

  afterEach(async () => {
    jest.useRealTimers();
    await app?.close();
    app = undefined;
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(SAVED_ENV)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  async function boot(
    rows: readonly Record<string, unknown>[],
  ): Promise<TestingModule> {
    const { SubscriptionsDailyModule } = await import(
      '@/modules/subscriptions/subscriptions-daily.module'
    );
    prisma = createPrismaFake(rows);
    app = await Test.createTestingModule({
      imports: [SubscriptionsDailyModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma.client)
      .compile();
    await app.init();
    return app;
  }

  it('arranca sin los trabajadores de reservas ni temporizadores, aunque el reloj avance', async () => {
    const context = await boot([]);
    const { BookingsExpiryService } = await import(
      '@/modules/bookings/bookings-expiry.service'
    );
    const { BookingRemindersService } = await import(
      '@/modules/bookings/booking-reminders.service'
    );
    const { NotificationOutboxService } = await import(
      '@/modules/bookings/notification-outbox.service'
    );
    const { BookingNoticeRetryService } = await import(
      '@/modules/bookings/booking-notice-retry.service'
    );

    // `jest.getTimerCount()` ve también los `setInterval(...).unref()` de los
    // trabajadores: cero significa que ninguno se llegó a programar.
    expect(jest.getTimerCount()).toBe(0);
    for (const worker of [
      BookingsExpiryService,
      BookingRemindersService,
      NotificationOutboxService,
      BookingNoticeRetryService,
    ]) {
      expect(() => context.get(worker, { strict: false })).toThrow();
    }

    await jest.advanceTimersByTimeAsync(26 * 60 * 60 * 1000);

    expect(jest.getTimerCount()).toBe(0);
    expect(prisma.calls).toHaveLength(0);
  });

  it('no escribe nada en --dry-run ni siquiera con una suscripción vencida', async () => {
    const context = await boot([dueRow()]);

    const result = await runSubscriptionsDaily({
      argv: ['--dry-run'],
      createContext: async () => context,
    });

    expect(result.dryRun).toBe(true);
    expect(result.evaluated).toBe(1);
    expect(result.expired).toBe(1);
    expect(prisma.writes()).toEqual([]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('el camino normal sigue facturando: caduca y sincroniza el plan', async () => {
    const context = await boot([dueRow()]);

    const result = await runSubscriptionsDaily({
      argv: [],
      createContext: async () => context,
    });

    expect(result.dryRun).toBe(false);
    expect(result.evaluated).toBe(1);
    expect(result.expired).toBe(1);
    expect(prisma.writes().map((call) => `${call.model}.${call.method}`)).toEqual(
      [
        '$transaction.$transaction',
        'subscription.updateMany',
        'subscriptionEvent.create',
        'establishment.update',
      ],
    );
  });

  it('conserva el alias y el comando npm documentado', () => {
    const root = REPO_ROOT;
    const pkg = JSON.parse(
      fs.readFileSync(path.join(root, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    expect(pkg.scripts['subscriptions:daily']).toBe(
      'ts-node -r tsconfig-paths/register scripts/subscriptions-daily.ts',
    );

    const script = fs.readFileSync(
      path.join(root, 'scripts/subscriptions-daily.ts'),
      'utf8',
    );
    expect(script).toContain('subscriptions-daily.command');
    expect(script).not.toMatch(/from '[^']*app\.module'/);
  });
});
