import {
  SubscriptionChargeStatus,
  SubscriptionPeriodStatus,
  SubscriptionStatus,
} from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService } from '@/config/app-config.service';
import type {
  PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  SubscriptionBillingService,
} from '@/modules/subscriptions/subscriptions-billing.service';
import {
  acceptsAutomaticCharge,
  checkoutFailureKind,
  dailyChargeReference,
  dailyChargeStillAllowed,
  isReclaimableReservation,
  loadDailyReservation,
  openDailyChargeAttempt,
  type DailyChargeRow,
  type DailyChargeSnapshot,
} from '@/modules/subscriptions/subscriptions-daily-attempt';
import {
  lockedSubscriptionRow,
  periodLockRow,
} from './mocks/payment-reservation.mock';
import { CURRENCY, ESTABLISHMENT_ID, GATEWAY_CHECKOUT_SCRIPT_URL, LOCAL_API_PUBLIC_URL, LOCAL_WEB_APP_URL, PERIOD_ID, SECOND_CHARGE_ROW_ID, SUBSCRIPTION_ID } from './mocks/subscription-fixtures';

it.each([400,401,403,422])('no reintenta automáticamente el error HTTP %i',async status=>{
  const reason=checkoutFailureKind({code:'GATEWAY_UNAVAILABLE',details:{status}});
  expect(reason).toBe('checkout_blocked');
  const findFirst=jest.fn().mockResolvedValue({status:'failed',providerStatus:reason,checkoutSessionId:null,
    reference:dailyChargeReference(PERIOD_ID,1),attempt:1,updatedAt:NOW});
  const result=await loadDailyReservation({subscriptionCharge:{findFirst}} as unknown as PrismaService,PERIOD_ID,LATER);
  expect(result.blocked).toBe(true);
});

it.each([408,429,500,503])('distingue el error temporal HTTP %i',status=>{
  expect(checkoutFailureKind({code:'GATEWAY_UNAVAILABLE',details:{status}})).toBe('gateway_transient');
});

const NOW = new Date('2026-12-02T00:00:00.000Z');
const PERIOD_START = new Date('2026-12-01T00:00:00.000Z');
const LATER = new Date(NOW.getTime() + 86_400_000);

interface StoredCharge {
  id: string;
  subscriptionId: string;
  periodId: string;
  attempt: number;
  reference: string;
  amountMinor: bigint;
  currency: string;
  status: SubscriptionChargeStatus;
  checkoutSessionId: string | null;
  updatedAt: Date;
}

interface StoredEvent {
  subscriptionId: string;
  type: string;
  metadata?: Record<string, unknown>;
}

interface StoredPeriod {
  id: string;
  subscriptionId: string;
  startsAt: Date;
  amountMinor: bigint;
  currency: string;
  planId: string;
}

interface ChargeWhere {
  id?: string;
  periodId?: string;
  attempt?: number;
  checkoutSessionId?: string | null;
  status?: SubscriptionChargeStatus | { in: SubscriptionChargeStatus[] };
  updatedAt?: Date;
}

interface ChargeData {
  status?: SubscriptionChargeStatus;
  checkoutSessionId?: string;
  updatedAt?: Date;
}

/** Como Prisma: un estado suelto o `{ in: [...] }` filtran igual. */
function statusMatches(
  filter: SubscriptionChargeStatus | { in: SubscriptionChargeStatus[] },
  status: SubscriptionChargeStatus,
): boolean {
  return typeof filter === 'string' ? filter === status : filter.in.includes(status);
}

/**
 * Prisma en memoria con las dos restricciones que hacen la carrera real:
 * `(period, attempt)` y `(subscription, startsAt)` son únicos, y el reclamo de
 * una reserva muerta es un `UPDATE` condicionado a la versión leída.
 */
function buildStore(
  options: { subscription?: DailyChargeSnapshot | null; due?: Record<string, unknown>[] } = {},
) {
  const store = {
    clock: NOW,
    calls: [] as string[],
    charges: [] as StoredCharge[],
    events: [] as StoredEvent[],
    periods: [] as StoredPeriod[],
    freshSelects: [] as Record<string, unknown>[],
    dueWheres: [] as Record<string, unknown>[],
    /** El período sigue abierto al bloquearlo (pendiente, sin pago). */
    lockOpen: true,
    /** Hay una transferencia pendiente sobre el período. */
    pendingReport: false,
    /**
     * Contrato tal como lo devuelve el bloqueo `FOR UPDATE`. Arranca igual que
     * la relectura previa al checkout; la suite lo cambia para modelar lo que
     * pasa mientras la sesión está en vuelo.
     */
    locked: null as DailyChargeSnapshot | null,
  };
  const subscription =
    options.subscription === undefined ? freshSnapshot() : options.subscription;
  store.locked = subscription;

  const chargeClient = {
    async findFirst({
      where,
      orderBy,
    }: {
      where: { periodId: string };
      orderBy?: { attempt?: 'asc' | 'desc' };
    }) {
      store.calls.push('charge.findFirst');
      const rows = store.charges.filter((row) => row.periodId === where.periodId);
      if (rows.length === 0) return null;
      // Prisma devuelve la fila que pide el `orderBy`; el mock también, para
      // que la elección del intento sea determinista y no «la primera del
      // arreglo».
      const ordered =
        orderBy?.attempt === 'desc'
          ? [...rows].sort((a, b) => b.attempt - a.attempt)
          : rows;
      // Copia, como una lectura real: el reclamador no puede mutar la fila que
      // ya leyó otra ejecución.
      return { ...ordered[0] };
    },
    async create({ data }: { data: Omit<StoredCharge, 'id' | 'status' | 'checkoutSessionId'> }) {
      store.calls.push('charge.create');
      const taken = store.charges.some(
        (charge) => charge.periodId === data.periodId && charge.attempt === data.attempt,
      );
      if (taken) throw { code: 'P2002' };

      const charge: StoredCharge = {
        id: `charge-${store.charges.length + 1}`,
        ...data,
        status: SubscriptionChargeStatus.pending,
        checkoutSessionId: null,
        // La reserva puede traer su propio `updatedAt` (el reloj de la
        // pasada); si no, se fecha con el del servidor, como Prisma.
        updatedAt: data.updatedAt ?? store.clock,
      };
      store.charges.push(charge);
      return { id: charge.id, reference: charge.reference };
    },
    async updateMany({ where, data }: { where: ChargeWhere; data: ChargeData }) {
      store.calls.push('charge.updateMany');
      let count = 0;
      for (const charge of store.charges) {
        if (where.id !== undefined && charge.id !== where.id) continue;
        if (where.attempt !== undefined && charge.attempt !== where.attempt) continue;
        if (
          where.checkoutSessionId !== undefined &&
          charge.checkoutSessionId !== where.checkoutSessionId
        ) {
          continue;
        }
        if (where.status !== undefined && !statusMatches(where.status, charge.status)) {
          continue;
        }
        if (
          where.updatedAt !== undefined &&
          charge.updatedAt.getTime() !== where.updatedAt.getTime()
        ) {
          continue;
        }
        Object.assign(charge, data, { updatedAt: data.updatedAt ?? store.clock });
        count += 1;
      }
      return { count };
    },
    async update({ where, data }: { where: { id: string }; data: ChargeData }) {
      store.calls.push('charge.update');
      const charge = store.charges.find((row) => row.id === where.id);
      if (!charge) throw new Error(`charge ${where.id} not found`);
      Object.assign(charge, data, {
        // Prisma respeta el `updatedAt` explícito; el reloj del servidor solo
        // se usa cuando la escritura no lo trae.
        updatedAt: data.updatedAt ?? store.clock,
      });
      return charge;
    },
  };

  const eventClient = {
    async count() {
      return store.events.filter(event => ['daily_charge_opened','daily_charge_failed'].includes(event.type)).length;
    },
    async create({ data }: { data: StoredEvent }) {
      store.events.push(data);
      return { id: `event-${store.events.length}` };
    },
  };

  const periodClient = {
    async findUnique({
      where,
    }: {
      where: { subscriptionId_startsAt: { subscriptionId: string; startsAt: Date } };
    }) {
      store.calls.push('period.findUnique');
      const key = where.subscriptionId_startsAt;
      return (
        store.periods.find(
          (period) =>
            period.subscriptionId === key.subscriptionId &&
            period.startsAt.getTime() === key.startsAt.getTime(),
        ) ?? null
      );
    },
    async create({
      data,
    }: {
      data: Omit<StoredPeriod, 'id'>;
    }) {
      store.calls.push('period.create');
      const taken = store.periods.some(
        (period) =>
          period.subscriptionId === data.subscriptionId &&
          period.startsAt.getTime() === data.startsAt.getTime(),
      );
      if (taken) throw { code: 'P2002' };

      const period: StoredPeriod = { id: PERIOD_ID, ...data };
      store.periods.push(period);
      return { ...period, charges: [], transferReports: [] };
    },
  };

  const prisma = {
    billingRedemption: { findUnique: async () => null },
    subscription: {
      async findMany(args: { where?: Record<string, unknown> } = {}) {
        store.calls.push('subscription.findMany');
        store.dueWheres.push(args.where ?? {});
        return options.due ?? [];
      },
      async findUnique(args: { select?: Record<string, unknown> } = {}) {
        store.calls.push('subscription.findUnique');
        // La relectura de la fila fija que hace la apertura se guarda: lo que
        // selecciona es parte del contrato (sin `cancelAtPeriodEnd` la baja
        // programada no se puede revalidar).
        store.freshSelects.push(args.select ?? {});
        return subscription;
      },
    },
    subscriptionPeriod: periodClient,
    subscriptionCharge: chargeClient,
    subscriptionEvent: eventClient,
    async $transaction(callback: (client: unknown) => unknown) {
      return callback({
        $queryRaw: async (query: TemplateStringsArray) => {
          const text = query[0];
          if (text.includes('subscription_transfer_reports')) {
            return store.pendingReport ? [{ id: 'report-1' }] : [];
          }
          // Cargo → suscripción → período: cada bloqueo contesta su tabla.
          if (text.includes('FROM subscription_charges')) return [{ id: 'charge-locked' }];
          if (text.includes('AS subscription_status')) {
            return store.locked === null ? [] : [lockedRow(store.locked)];
          }
          if (text.includes('AS period_status')) {
            return [
              store.lockOpen
                ? periodLockRow()
                : periodLockRow({
                    period_status: SubscriptionPeriodStatus.paid,
                    period_paid_at: PERIOD_START,
                  }),
            ];
          }
          return [{ id: PERIOD_ID }];
        },
        billingRedemption: prisma.billingRedemption,
        subscriptionPeriod: periodClient,
        subscriptionCharge: {
          create: chargeClient.create,
          update: chargeClient.update,
          updateMany: chargeClient.updateMany,
        },
        subscriptionEvent: eventClient,
      });
    },
  };

  return { store, prisma: prisma as unknown as PrismaService };
}

function freshSnapshot(
  overrides: Partial<DailyChargeSnapshot> = {},
): DailyChargeSnapshot {
  return {
    status: SubscriptionStatus.active,
    autoRenew: true,
    cancelAtPeriodEnd: false,
    autoChargeConsentAt: PERIOD_START,
    autoChargeRevokedAt: null,
    currentPeriodEnd: PERIOD_START,
    ...overrides,
  };
}

/** El contrato con la forma de la fila que devuelve `lockSubscription`. */
function lockedRow(snapshot: DailyChargeSnapshot) {
  return lockedSubscriptionRow({
    subscription_status: snapshot.status,
    current_period_end: snapshot.currentPeriodEnd,
    auto_renew: snapshot.autoRenew,
    cancel_at_period_end: snapshot.cancelAtPeriodEnd,
    auto_charge_consent_at: snapshot.autoChargeConsentAt,
    auto_charge_revoked_at: snapshot.autoChargeRevokedAt,
  });
}

function storedCharge(overrides: Partial<StoredCharge> = {}): DailyChargeRow {
  return {
    id: 'charge-old',
    reference: dailyChargeReference(PERIOD_ID),
    attempt: 1,
    status: SubscriptionChargeStatus.pending,
    checkoutSessionId: null,
    updatedAt: new Date(NOW.getTime() - 86_400_000),
    ...overrides,
  };
}

function portalAttempt(): StoredCharge {
  return {
    id: SECOND_CHARGE_ROW_ID,
    subscriptionId: SUBSCRIPTION_ID,
    periodId: PERIOD_ID,
    attempt: 2,
    reference: 'sub_portal_a2',
    amountMinor: 49_900n,
    currency: CURRENCY,
    status: SubscriptionChargeStatus.pending,
    checkoutSessionId: 'sess-2',
    updatedAt: NOW,
  };
}

function dueRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SUBSCRIPTION_ID,
    establishmentId: ESTABLISHMENT_ID,
    planId: 'basic',
    periodicity: 'monthly',
    priceMinor: 49_900n,
    currency: CURRENCY,
    nextChargeAt: PERIOD_START,
    currentPeriodEnd: PERIOD_START,
    pendingPlanId: null,
    pendingPlanEffectiveAt: null,
    cancelAtPeriodEnd: false,
    autoRenew: true,
    autoChargeConsentAt: PERIOD_START,
    autoChargeRevokedAt: null,
    ...overrides,
  };
}

const config = {
  apiPublicUrl: LOCAL_API_PUBLIC_URL,
  env: { WEB_APP_URL: LOCAL_WEB_APP_URL },
} as unknown as AppConfigService;

function buildLogger() {
  return { raw: { info: jest.fn(), warn: jest.fn() } };
}

function buildGateway(failures = 0, onCheckout?: () => void) {
  const sessions: { reference: string; amountMinor: bigint; currency: string }[] = [];
  let pending = failures;
  const gateway = {
    async createCheckoutSession(input: {
      reference: string;
      amountMinor: bigint;
      currency: string;
    }) {
      // Punto de interleaving: lo que ocurre mientras el gateway responde
      // (un webhook que finaliza el cargo, otra pasada que lo reclama).
      onCheckout?.();
      if (pending > 0) {
        pending -= 1;
        throw new Error('gateway down');
      }
      sessions.push(input);
      return {
        sessionId: `sess-${sessions.length}`,
        checkoutScriptUrl: GATEWAY_CHECKOUT_SCRIPT_URL,
        testMode: true,
      };
    },
  };
  return { gateway: gateway as unknown as PaymentGateway, sessions };
}

describe('cobro diario — referencia, reserva y revalidación', () => {
  it('la referencia del intento es estable, por período, sin azar', () => {
    expect(dailyChargeReference(PERIOD_ID)).toBe(dailyChargeReference(PERIOD_ID));
    expect(dailyChargeReference(PERIOD_ID)).toBe(
      'sub_3f1d2c3b4a5946879a0b1c2d3e4f5a6ba1',
    );
    expect(dailyChargeReference('otro-periodo')).not.toBe(
      dailyChargeReference(PERIOD_ID),
    );
    // Dos procesos distintos calculan la misma referencia: el reintento y el
    // webhook tardío apuntan al mismo cobro.
    expect(dailyChargeReference(PERIOD_ID).length).toBeLessThanOrEqual(40);
    // Mismo espacio que las referencias de contrato: `sub_` es lo que el
    // webhook busca en `subscription_charges.reference` al recibir
    // `x_id_invoice`, sin recortes ni normalización.
    expect(dailyChargeReference(PERIOD_ID)).toMatch(/^sub_[0-9a-f]{32}a1$/);
  });

  it('el cobro automático exige renovación, consentimiento e importe', () => {
    const granted = {
      autoRenew: true,
      autoChargeConsentAt: PERIOD_START,
      autoChargeRevokedAt: null,
    };

    expect(acceptsAutomaticCharge(granted, 49_900n)).toBe(true);
    expect(acceptsAutomaticCharge({ ...granted, autoRenew: false }, 49_900n)).toBe(
      false,
    );
    expect(
      acceptsAutomaticCharge({ ...granted, autoChargeConsentAt: null }, 49_900n),
    ).toBe(false);
    expect(
      acceptsAutomaticCharge(
        { ...granted, autoChargeRevokedAt: new Date(PERIOD_START.getTime() + 1) },
        49_900n,
      ),
    ).toBe(false);
    // Free: nada que cobrar aunque el consentimiento siga vigente.
    expect(acceptsAutomaticCharge(granted, 0n)).toBe(false);
  });

  it('una reserva sin sesión solo se reclama pasado el margen', () => {
    expect(isReclaimableReservation(storedCharge(), NOW)).toBe(true);
    expect(
      isReclaimableReservation(
        storedCharge({ status: SubscriptionChargeStatus.failed }),
        NOW,
      ),
    ).toBe(true);
    // Fresca: otra ejecución puede estar en vuelo.
    expect(
      isReclaimableReservation(
        storedCharge({ updatedAt: new Date(NOW.getTime() - 1_000) }),
        NOW,
      ),
    ).toBe(false);
    // Con sesión no se toca: hay un checkout vivo para el socio.
    expect(
      isReclaimableReservation(storedCharge({ checkoutSessionId: 'sess-1' }), NOW),
    ).toBe(false);
    // Liquidada: jamás se vuelve a cobrar el período.
    expect(
      isReclaimableReservation(
        storedCharge({ status: SubscriptionChargeStatus.paid }),
        NOW,
      ),
    ).toBe(false);
  });

  it('un período que aún no existe en dry-run no se consulta', async () => {
    const { prisma, store } = buildStore();

    const reservation = await loadDailyReservation(
      prisma,
      'dry-run-period',
      NOW,
    );

    expect(reservation).toEqual({ blocked: false, row: null });
    expect(store.calls).not.toContain('charge.findFirst');
  });

  it('el intento vivo bloquea y el muerto se ofrece para reclamar', async () => {
    const live = buildStore();
    live.store.charges.push({
      id: 'charge-live',
      subscriptionId: SUBSCRIPTION_ID,
      periodId: PERIOD_ID,
      attempt: 1,
      reference: dailyChargeReference(PERIOD_ID),
      amountMinor: 49_900n,
      currency: CURRENCY,
      status: SubscriptionChargeStatus.pending,
      checkoutSessionId: 'sess-live',
      updatedAt: NOW,
    });
    expect(await loadDailyReservation(live.prisma, PERIOD_ID, NOW)).toMatchObject({
      blocked: true,
    });

    const dead = buildStore();
    dead.store.charges.push({
      ...storedCharge(),
      subscriptionId: SUBSCRIPTION_ID,
      periodId: PERIOD_ID,
      attempt: 1,
      amountMinor: 49_900n,
      currency: CURRENCY,
    });
    const reservation = await loadDailyReservation(dead.prisma, PERIOD_ID, NOW);
    expect(reservation.blocked).toBe(false);
    expect(reservation.row?.id).toBe('charge-old');
  });

  it('revalida consentimiento, renovación y ciclo vigente antes del checkout', () => {
    expect(dailyChargeStillAllowed(freshSnapshot(), PERIOD_START, NOW)).toBe(true);
    expect(dailyChargeStillAllowed(null, PERIOD_START, NOW)).toBe(false);

    // Revocado después de conceder: no se abre sesión.
    expect(
      dailyChargeStillAllowed(
        freshSnapshot({ autoChargeRevokedAt: new Date(PERIOD_START.getTime() + 1) }),
        PERIOD_START,
        NOW,
      ),
    ).toBe(false);
    // Vuelto a conceder: la revocación quedó atrás.
    expect(
      dailyChargeStillAllowed(
        freshSnapshot({
          autoChargeConsentAt: new Date(PERIOD_START.getTime() + 2),
          autoChargeRevokedAt: new Date(PERIOD_START.getTime() + 1),
        }),
        PERIOD_START,
        NOW,
      ),
    ).toBe(true);
    expect(
      dailyChargeStillAllowed(freshSnapshot({ autoRenew: false }), PERIOD_START, NOW),
    ).toBe(false);
    expect(
      dailyChargeStillAllowed(
        freshSnapshot({ status: SubscriptionStatus.paused }),
        PERIOD_START,
        NOW,
      ),
    ).toBe(false);
    // Otro ciclo: el período leído ya no es el que se iba a cobrar.
    expect(
      dailyChargeStillAllowed(
        freshSnapshot({ currentPeriodEnd: new Date(PERIOD_START.getTime() + 86_400_000) }),
        PERIOD_START,
        NOW,
      ),
    ).toBe(false);
    // Baja programada: el ciclo no se renueva, así que no hay checkout que abrir.
    expect(
      dailyChargeStillAllowed(
        freshSnapshot({ cancelAtPeriodEnd: true }),
        PERIOD_START,
        NOW,
      ),
    ).toBe(false);
    // Pasadas las 168 horas del fin del ciclo no se abre otra sesión.
    expect(
      dailyChargeStillAllowed(
        freshSnapshot(),
        PERIOD_START,
        new Date(PERIOD_START.getTime() + 7 * 86_400_000),
      ),
    ).toBe(false);
  });
});

describe('cobro diario — apertura del intento', () => {
  it('reserva la fila antes de llamar al gateway y guarda sesión y evento', async () => {
    const { prisma, store } = buildStore();
    const { gateway, sessions } = buildGateway();

    const outcome = await openDailyChargeAttempt(
      {
        prisma,
        config,
        logger: buildLogger() as unknown as AppLogger,
        gateway,
        clock: () => NOW,
      },
      {
        subscriptionId: SUBSCRIPTION_ID,
        period: { id: PERIOD_ID, amountMinor: 49_900n, currency: CURRENCY },
        periodStart: PERIOD_START,
        reservation: null,
      },
    );

    expect(outcome).toBe('charged');
    expect(store.calls.indexOf('charge.create')).toBeLessThan(
      store.calls.indexOf('subscription.findUnique'),
    );
    expect(store.charges).toHaveLength(1);
    expect(store.charges[0]).toMatchObject({
      attempt: 1,
      reference: dailyChargeReference(PERIOD_ID),
      amountMinor: 49_900n,
      checkoutSessionId: 'sess-1',
      status: SubscriptionChargeStatus.pending,
    });
    expect(sessions[0].reference).toBe(dailyChargeReference(PERIOD_ID));
    expect(store.events).toEqual([
      expect.objectContaining({
        type: 'daily_charge_opened',
        metadata: expect.objectContaining({
          periodId: PERIOD_ID,
          reference: dailyChargeReference(PERIOD_ID),
        }),
      }),
    ]);
  });

  it('no publica la sesión si el período se cierra mientras el checkout está en vuelo', async () => {
    const { prisma, store } = buildStore();
    // La transferencia aprobada cierra el período durante la llamada al gateway.
    const { gateway, sessions } = buildGateway(0, () => {
      store.lockOpen = false;
    });

    const outcome = await openDailyChargeAttempt(
      {
        prisma,
        config,
        logger: buildLogger() as unknown as AppLogger,
        gateway,
        clock: () => NOW,
      },
      {
        subscriptionId: SUBSCRIPTION_ID,
        period: { id: PERIOD_ID, amountMinor: 49_900n, currency: CURRENCY },
        periodStart: PERIOD_START,
        reservation: null,
      },
    );

    expect(sessions).toHaveLength(1);
    expect(outcome).toBe('skipped');
    expect(store.charges[0].checkoutSessionId).toBeNull();
    expect(store.events).toEqual([]);
  });

  it('no publica la sesión si llega una transferencia pendiente durante el checkout', async () => {
    const { prisma, store } = buildStore();
    const { gateway } = buildGateway(0, () => {
      store.pendingReport = true;
    });

    const outcome = await openDailyChargeAttempt(
      {
        prisma,
        config,
        logger: buildLogger() as unknown as AppLogger,
        gateway,
        clock: () => NOW,
      },
      {
        subscriptionId: SUBSCRIPTION_ID,
        period: { id: PERIOD_ID, amountMinor: 49_900n, currency: CURRENCY },
        periodStart: PERIOD_START,
        reservation: null,
      },
    );

    expect(outcome).toBe('skipped');
    expect(store.charges[0].checkoutSessionId).toBeNull();
    expect(store.events).toEqual([]);
  });

  it('fecha la reserva con el reloj real, no con la hora congelada del lote', async () => {
    // La pasada arrancó 16 minutos antes de llegar a este período: su hora del
    // lote ya cayó fuera del margen de reclamo. Si la reserva naciera con esa
    // hora, la pasada que arranca ahora (con `NOW` como hora de lote) vería la
    // fila muerta y abriría una segunda sesión para el mismo período.
    const { prisma, store } = buildStore();
    let concurrent: Promise<{ blocked: boolean }> | null = null;
    const { gateway, sessions } = buildGateway(0, () => {
      // La pasada solapada consulta el período mientras este checkout está en
      // vuelo: la fila ya está reservada y todavía no tiene sesión.
      concurrent = loadDailyReservation(prisma, PERIOD_ID, NOW);
    });

    const outcome = await openDailyChargeAttempt(
      {
        prisma,
        config,
        logger: buildLogger() as unknown as AppLogger,
        gateway,
        clock: () => NOW,
      },
      {
        subscriptionId: SUBSCRIPTION_ID,
        period: { id: PERIOD_ID, amountMinor: 49_900n, currency: CURRENCY },
        periodStart: PERIOD_START,
        reservation: null,
      },
    );

    expect(outcome).toBe('charged');
    expect(sessions).toHaveLength(1);
    // La fila quedó fechada con el reloj real, no con la hora del lote.
    expect(store.charges[0].updatedAt).toEqual(NOW);
    // Y la pasada solapada no la roba: la selección de vencidas sigue el reloj
    // del lote, pero el lease de la reserva no.
    expect((await concurrent!).blocked).toBe(true);
    expect(store.charges).toHaveLength(1);
    expect(store.events).toHaveLength(1);
  });

  it('el cierre del intento fecha con el reloj real y no con el del lote', async () => {
    const acquiredAt = new Date(NOW.getTime() + 5 * 60 * 1000);
    const completedAt = new Date(NOW.getTime() + 9 * 60 * 1000);
    const batchNow = new Date(NOW.getTime() - 16 * 60 * 1000);
    // El gateway responde casi diez minutos después de que el lote arrancara.
    const ticks = [acquiredAt, completedAt];
    const { prisma, store } = buildStore();
    const { gateway } = buildGateway(1);

    const outcome = await openDailyChargeAttempt(
      {
        prisma,
        config,
        logger: buildLogger() as unknown as AppLogger,
        gateway,
        clock: () => ticks.shift() ?? completedAt,
      },
      {
        subscriptionId: SUBSCRIPTION_ID,
        period: { id: PERIOD_ID, amountMinor: 49_900n, currency: CURRENCY },
        periodStart: PERIOD_START,
        reservation: null,
      },
    );

    expect(outcome).toBe('withoutSession');
    // El lease nació con la hora de la adquisición y la versión del cierre es
    // la del fallo: el intento no queda muerto al instante pese a que la hora
    // del lote es anterior al margen.
    expect(store.charges[0].updatedAt).toEqual(completedAt);
    expect(isReclaimableReservation(store.charges[0], completedAt)).toBe(false);
    expect(isReclaimableReservation(store.charges[0], batchNow)).toBe(false);
    expect(
      store.events.find((event) => event.type === 'daily_charge_failed')?.metadata,
    ).toMatchObject({ now: completedAt.toISOString() });
  });

  it('dos pasadas simultáneas abren una sola sesión', async () => {
    const { prisma, store } = buildStore();
    const { gateway, sessions } = buildGateway();
    const deps = {
      prisma,
      config,
      logger: buildLogger() as unknown as AppLogger,
      gateway,
      clock: () => NOW,
    };
    const input = {
      subscriptionId: SUBSCRIPTION_ID,
      period: { id: PERIOD_ID, amountMinor: 49_900n, currency: CURRENCY },
      periodStart: PERIOD_START,
      reservation: null,
      now: NOW,
    };

    const outcomes = await Promise.all([
      openDailyChargeAttempt(deps, input),
      openDailyChargeAttempt(deps, input),
    ]);

    expect(outcomes.sort()).toEqual(['charged', 'skipped']);
    expect(sessions).toHaveLength(1);
    expect(store.charges).toHaveLength(1);
    expect(store.events).toHaveLength(1);
  });

  it('el fallo del gateway deja el intento reclamable con la misma referencia', async () => {
    const { prisma, store } = buildStore();
    const { gateway, sessions } = buildGateway(1);
    const logger = buildLogger();
    const deps = {
      prisma,
      config,
      logger: logger as unknown as AppLogger,
      gateway,
      clock: () => NOW,
    };
    const input = {
      subscriptionId: SUBSCRIPTION_ID,
      period: { id: PERIOD_ID, amountMinor: 49_900n, currency: CURRENCY },
      periodStart: PERIOD_START,
      reservation: null,
      now: NOW,
    };

    expect(await openDailyChargeAttempt(deps, input)).toBe('withoutSession');
    expect(sessions).toHaveLength(0);
    expect(store.charges[0]).toMatchObject({
      status: SubscriptionChargeStatus.failed,
      checkoutSessionId: null,
    });
    expect(store.events).toEqual([
      expect.objectContaining({
        type: 'daily_charge_failed',
        metadata: expect.objectContaining({ reason: 'gateway_error' }),
      }),
    ]);

    // La pasada siguiente, ya pasado el margen, reclama el intento muerto en
    // lugar de dejarlo bloqueado y reusa la referencia del primer intento.
    const sameDay = await loadDailyReservation(prisma, PERIOD_ID, new Date(LATER.getTime() - 1));
    expect(sameDay.blocked).toBe(true);
    store.clock = LATER;
    const reservation = await loadDailyReservation(prisma, PERIOD_ID, LATER);
    expect(reservation.blocked).toBe(false);
    expect(
      await openDailyChargeAttempt(deps, {
        ...input,
        reservation: reservation.row,
      }),
    ).toBe('charged');

    expect(sessions).toHaveLength(1);
    expect(sessions[0].reference).toBe(dailyChargeReference(PERIOD_ID));
    expect(store.charges).toHaveLength(1);
    expect(store.charges[0]).toMatchObject({
      checkoutSessionId: 'sess-1',
      status: SubscriptionChargeStatus.pending,
    });
  });

  it('la revocación entre el lote y el checkout no abre sesión', async () => {
    const { prisma, store } = buildStore({
      subscription: freshSnapshot({
        autoChargeRevokedAt: new Date(PERIOD_START.getTime() + 60_000),
      }),
    });
    const { gateway, sessions } = buildGateway();

    const outcome = await openDailyChargeAttempt(
      {
        prisma,
        config,
        logger: buildLogger() as unknown as AppLogger,
        gateway,
        clock: () => NOW,
      },
      {
        subscriptionId: SUBSCRIPTION_ID,
        period: { id: PERIOD_ID, amountMinor: 49_900n, currency: CURRENCY },
        periodStart: PERIOD_START,
        reservation: null,
      },
    );

    expect(outcome).toBe('withoutSession');
    expect(sessions).toHaveLength(0);
    expect(store.charges[0]).toMatchObject({
      status: SubscriptionChargeStatus.failed,
      checkoutSessionId: null,
    });
    expect(store.events).toEqual([
      expect.objectContaining({
        type: 'daily_charge_failed',
        metadata: expect.objectContaining({ reason: 'revalidation_failed' }),
      }),
    ]);
  });

  it('la baja programada entre el lote y el checkout no abre sesión', async () => {
    // La fila del lote ya venía vencida y con consentimiento vigente; la sede
    // programó la baja mientras la pasada llegaba al período. El checkout no se
    // abre: la relectura previa lo exige y por eso la selección la incluye.
    const { prisma, store } = buildStore({
      subscription: freshSnapshot({ cancelAtPeriodEnd: true }),
    });
    const { gateway, sessions } = buildGateway();

    const outcome = await openDailyChargeAttempt(
      {
        prisma,
        config,
        logger: buildLogger() as unknown as AppLogger,
        gateway,
        clock: () => NOW,
      },
      {
        subscriptionId: SUBSCRIPTION_ID,
        period: { id: PERIOD_ID, amountMinor: 49_900n, currency: CURRENCY },
        periodStart: PERIOD_START,
        reservation: null,
      },
    );

    expect(outcome).toBe('withoutSession');
    expect(sessions).toHaveLength(0);
    // La relectura justo antes del checkout pide la columna que se revalida:
    // sin ella el `false` de la baja programada sería invisible.
    expect(store.freshSelects[0]).toMatchObject({ cancelAtPeriodEnd: true });
    expect(store.charges[0]).toMatchObject({
      status: SubscriptionChargeStatus.failed,
      checkoutSessionId: null,
    });
    expect(store.events).toEqual([
      expect.objectContaining({
        type: 'daily_charge_failed',
        metadata: expect.objectContaining({ reason: 'revalidation_failed' }),
      }),
    ]);
  });

  it('la baja programada mientras el checkout está en vuelo no publica la sesión', async () => {
    // La relectura previa ya pasó con el contrato vigente; la sede pidió la baja
    // mientras el gateway respondía. Solo el contrato bloqueado lo ve, así que
    // la sesión no se guarda: quedaría una sede pagando el ciclo que rechazó.
    const { prisma, store } = buildStore();
    const { gateway, sessions } = buildGateway(0, () => {
      store.locked = freshSnapshot({ cancelAtPeriodEnd: true });
    });

    const outcome = await openDailyChargeAttempt(
      {
        prisma,
        config,
        logger: buildLogger() as unknown as AppLogger,
        gateway,
        clock: () => NOW,
      },
      {
        subscriptionId: SUBSCRIPTION_ID,
        period: { id: PERIOD_ID, amountMinor: 49_900n, currency: CURRENCY },
        periodStart: PERIOD_START,
        reservation: null,
      },
    );

    expect(sessions).toHaveLength(1);
    expect(outcome).toBe('withoutSession');
    // La sesión huérfana no se revoca —el gateway no ofrece cancelar sin cobro—
    // pero el intento se cierra con su referencia y sin sesión guardada, así la
    // pasada siguiente no lo reclama.
    expect(store.charges[0]).toMatchObject({
      status: SubscriptionChargeStatus.failed,
      checkoutSessionId: null,
    });
    expect(store.events).toEqual([
      expect.objectContaining({
        type: 'daily_charge_failed',
        metadata: expect.objectContaining({ reason: 'contract_withdrawn' }),
      }),
    ]);
  });

  it('dos reclamos de la misma reserva muerta: solo uno abre sesión', async () => {
    const { prisma, store } = buildStore();
    store.charges.push({
      ...storedCharge(),
      subscriptionId: SUBSCRIPTION_ID,
      periodId: PERIOD_ID,
      attempt: 1,
      amountMinor: 49_900n,
      currency: CURRENCY,
    });
    const { gateway, sessions } = buildGateway();
    const deps = {
      prisma,
      config,
      logger: buildLogger() as unknown as AppLogger,
      gateway,
      clock: () => NOW,
    };
    const first = await loadDailyReservation(prisma, PERIOD_ID, NOW);
    const second = await loadDailyReservation(prisma, PERIOD_ID, NOW);
    const input = {
      subscriptionId: SUBSCRIPTION_ID,
      period: { id: PERIOD_ID, amountMinor: 49_900n, currency: CURRENCY },
      periodStart: PERIOD_START,
      now: NOW,
    };

    const outcomes = await Promise.all([
      openDailyChargeAttempt(deps, { ...input, reservation: first.row }),
      openDailyChargeAttempt(deps, { ...input, reservation: second.row }),
    ]);

    expect(outcomes.sort()).toEqual(['charged', 'skipped']);
    expect(sessions).toHaveLength(1);
    expect(store.charges).toHaveLength(1);
    expect(store.events).toHaveLength(1);
  });

  it('reclamar un intento failed lo devuelve a pending antes del gateway', async () => {
    const { prisma, store } = buildStore();
    store.charges.push({
      ...storedCharge({ status: SubscriptionChargeStatus.failed }),
      subscriptionId: SUBSCRIPTION_ID,
      periodId: PERIOD_ID,
      amountMinor: 49_900n,
      currency: CURRENCY,
    });
    let observed: SubscriptionChargeStatus | null = null;
    const { gateway } = buildGateway(0, () => {
      observed = store.charges[0].status;
    });

    const reservation = await loadDailyReservation(prisma, PERIOD_ID, NOW);
    expect(reservation.blocked).toBe(false);
    const outcome = await openDailyChargeAttempt(
      {
        prisma,
        config,
        logger: buildLogger() as unknown as AppLogger,
        gateway,
        clock: () => NOW,
      },
      {
        subscriptionId: SUBSCRIPTION_ID,
        period: { id: PERIOD_ID, amountMinor: 49_900n, currency: CURRENCY },
        periodStart: PERIOD_START,
        reservation: reservation.row,
      },
    );

    expect(outcome).toBe('charged');
    // Mientras el gateway responde la fila ya no dice `failed`: el intento
    // reclamado está vivo y no puede marcarse como fallo por una pasada que lo
    // lea en ese instante.
    expect(observed).toBe(SubscriptionChargeStatus.pending);
    expect(store.charges[0]).toMatchObject({
      status: SubscriptionChargeStatus.pending,
      checkoutSessionId: 'sess-1',
    });
  });

  it('una reclamación posterior gana: la respuesta tardía no escribe ni cuenta', async () => {
    const { prisma, store } = buildStore();
    store.charges.push({
      ...storedCharge(),
      subscriptionId: SUBSCRIPTION_ID,
      periodId: PERIOD_ID,
      amountMinor: 49_900n,
      currency: CURRENCY,
    });
    const { gateway, sessions } = buildGateway(0, () => {
      // Otra pasada, ya pasado el margen de la reserva, reclama la fila
      // mientras ésta espera la respuesta del gateway.
      Object.assign(store.charges[0], {
        status: SubscriptionChargeStatus.pending,
        checkoutSessionId: null,
        updatedAt: LATER,
      });
    });

    const reservation = await loadDailyReservation(prisma, PERIOD_ID, NOW);
    const outcome = await openDailyChargeAttempt(
      {
        prisma,
        config,
        logger: buildLogger() as unknown as AppLogger,
        gateway,
        clock: () => NOW,
      },
      {
        subscriptionId: SUBSCRIPTION_ID,
        period: { id: PERIOD_ID, amountMinor: 49_900n, currency: CURRENCY },
        periodStart: PERIOD_START,
        reservation: reservation.row,
      },
    );

    expect(outcome).toBe('skipped');
    expect(sessions).toHaveLength(1);
    // La versión escrita por la otra pasada sigue intacta: ni sesión de esta
    // pasada ni evento de apertura.
    expect(store.charges[0]).toMatchObject({
      status: SubscriptionChargeStatus.pending,
      checkoutSessionId: null,
      updatedAt: LATER,
    });
    expect(store.events).toEqual([]);
  });

  it('el webhook que finaliza el cargo gana sobre la respuesta tardía', async () => {
    const { prisma, store } = buildStore();
    const { gateway } = buildGateway(0, () => {
      // El webhook cobra el intento mientras el gateway responde.
      Object.assign(store.charges[0], {
        status: SubscriptionChargeStatus.paid,
        checkoutSessionId: 'sess-webhook',
        updatedAt: new Date(NOW.getTime() + 1_000),
      });
    });

    const outcome = await openDailyChargeAttempt(
      {
        prisma,
        config,
        logger: buildLogger() as unknown as AppLogger,
        gateway,
        clock: () => NOW,
      },
      {
        subscriptionId: SUBSCRIPTION_ID,
        period: { id: PERIOD_ID, amountMinor: 49_900n, currency: CURRENCY },
        periodStart: PERIOD_START,
        reservation: null,
      },
    );

    expect(outcome).toBe('skipped');
    expect(store.charges[0]).toMatchObject({
      status: SubscriptionChargeStatus.paid,
      checkoutSessionId: 'sess-webhook',
    });
    expect(store.events).toEqual([]);
  });

  it('un fallo del gateway no marca failed si el webhook ya finalizó el intento', async () => {
    const { prisma, store } = buildStore();
    const { gateway } = buildGateway(1, () => {
      Object.assign(store.charges[0], {
        status: SubscriptionChargeStatus.paid,
        checkoutSessionId: 'sess-webhook',
        updatedAt: new Date(NOW.getTime() + 1_000),
      });
    });

    const outcome = await openDailyChargeAttempt(
      {
        prisma,
        config,
        logger: buildLogger() as unknown as AppLogger,
        gateway,
        clock: () => NOW,
      },
      {
        subscriptionId: SUBSCRIPTION_ID,
        period: { id: PERIOD_ID, amountMinor: 49_900n, currency: CURRENCY },
        periodStart: PERIOD_START,
        reservation: null,
      },
    );

    expect(outcome).toBe('skipped');
    expect(store.charges[0]).toMatchObject({
      status: SubscriptionChargeStatus.paid,
      checkoutSessionId: 'sess-webhook',
    });
    expect(store.events).toEqual([]);
  });

  it('un segundo intento del período no reabre el primero', async () => {
    const { prisma, store } = buildStore();
    store.charges.push(
      {
        ...storedCharge(),
        subscriptionId: SUBSCRIPTION_ID,
        periodId: PERIOD_ID,
        amountMinor: 49_900n,
        currency: CURRENCY,
      },
      portalAttempt(),
    );

    const reservation = await loadDailyReservation(prisma, PERIOD_ID, NOW);

    // El intento 1 está muerto, pero el período ya lo gestiona el portal: la
    // pasada diaria se aparta en vez de reabrir la fila vieja.
    expect(reservation.blocked).toBe(true);
    expect(reservation.row?.id).toBe(SECOND_CHARGE_ROW_ID);
  });

  it('el proceso diario no reabre un período que ya tiene un segundo intento', async () => {
    const { prisma, store } = buildStore({ due: [dueRow()] });
    store.periods.push({
      id: PERIOD_ID,
      subscriptionId: SUBSCRIPTION_ID,
      startsAt: PERIOD_START,
      amountMinor: 49_900n,
      currency: CURRENCY,
      planId: 'basic',
    });
    store.charges.push(
      {
        ...storedCharge(),
        subscriptionId: SUBSCRIPTION_ID,
        periodId: PERIOD_ID,
        amountMinor: 49_900n,
        currency: CURRENCY,
      },
      portalAttempt(),
    );
    const { gateway, sessions } = buildGateway();
    const service = new SubscriptionBillingService(
      prisma,
      config,
      buildLogger() as unknown as AppLogger,
      gateway,
      () => NOW,
    );

    const summary = await service.runDailyBilling(NOW);

    expect(summary).toMatchObject({ evaluated: 1, charged: 0, skipped: 1 });
    expect(sessions).toHaveLength(0);
    expect(store.charges[0].checkoutSessionId).toBeNull();
    expect(store.events).toEqual([]);
  });

  it('el proceso diario selecciona con la hora del lote y fecha con el reloj real', async () => {
    // El lote arranca con su hora congelada; el servicio recibe además el reloj
    // real, que es el que fecha el lease de la reserva.
    const batchNow = new Date(NOW.getTime() - 16 * 60 * 1000);
    const realNow = new Date(NOW.getTime());
    const { prisma, store } = buildStore({
      due: [dueRow({ nextChargeAt: batchNow })],
    });
    const { gateway, sessions } = buildGateway();
    const service = new SubscriptionBillingService(
      prisma,
      config,
      buildLogger() as unknown as AppLogger,
      gateway,
      () => realNow,
    );

    const summary = await service.runDailyBilling(batchNow);

    expect(summary).toMatchObject({ evaluated: 1, charged: 1 });
    expect(sessions).toHaveLength(1);
    // Las vencidas se eligen con la hora del lote…
    expect(store.dueWheres[0]).toMatchObject({
      status: SubscriptionStatus.active,
      nextChargeAt: { lte: batchNow },
    });
    // …y la reserva se fecha con el reloj real, no con esa hora vieja.
    expect(store.charges[0].updatedAt).toEqual(realNow);
    expect(isReclaimableReservation(store.charges[0], batchNow)).toBe(false);
  });

  it('deja un solo cobro y una sola sesión para el período', async () => {
    const { prisma, store } = buildStore({ due: [dueRow()] });
    const { gateway, sessions } = buildGateway();
    const service = new SubscriptionBillingService(
      prisma,
      config,
      buildLogger() as unknown as AppLogger,
      gateway,
      () => NOW,
    );

    const [first, second] = await Promise.all([
      service.runDailyBilling(NOW),
      service.runDailyBilling(NOW),
    ]);

    expect([first.charged, second.charged].sort()).toEqual([0, 1]);
    expect([first.skipped, second.skipped].sort()).toEqual([0, 1]);
    expect(first.evaluated + second.evaluated).toBe(2);
    expect(sessions).toHaveLength(1);
    expect(store.charges).toHaveLength(1);
    expect(store.periods).toHaveLength(1);
    expect(
      store.events.filter((event) => event.type === 'daily_charge_opened'),
    ).toHaveLength(1);
  });

  it('dry-run recorre el lote y no escribe nada', async () => {
    const { prisma, store } = buildStore({ due: [dueRow()] });
    const { gateway, sessions } = buildGateway();
    const service = new SubscriptionBillingService(
      prisma,
      config,
      buildLogger() as unknown as AppLogger,
      gateway,
      () => NOW,
    );

    const summary = await service.runDailyBilling(NOW, { dryRun: true });

    expect(summary).toMatchObject({ evaluated: 1, charged: 1 });
    expect(sessions).toHaveLength(0);
    expect(store.periods).toHaveLength(0);
    expect(store.charges).toHaveLength(0);
    expect(store.events).toHaveLength(0);
  });
});