import { Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import {
  BillingAdminService,
} from '@/modules/subscriptions/billing-admin.service';
import {
  adminChargeRow,
  BILLING_ADMIN_NOW,
  billingListItem,
  type BillingListItem,
  PAST_CYCLE_END,
  paidStatementCharge,
} from './mocks/billing-admin.mock';
import {
  ACTOR_ID,
  BASIC_MONTHLY_MINOR,
  CHARGE_ID,
  CURRENCY,
  DAY_MS,
  FOREIGN_CURRENCY,
  SUBSCRIPTION_ID,
  VENUE_NAME,
} from './mocks/subscription-fixtures';
import { RECONCILIATION_REFERENCE } from './mocks/subscription-reconciliation.mock';


/**
 * Panel del Maestro: cartera, intentos, incidencias, comisiones e indicadores.
 * Los dobles de Prisma reproducen la forma de las consultas (incluido el SQL
 * de las cohortes) y cada rama de decisión del servicio.
 */

const NOW = BILLING_ADMIN_NOW;

function build(overrides: {
  list?: BillingListItem[];
  charges?: Array<Record<string, unknown>>;
  flags?: Array<{ id: string; category: string }>;
  groupBy?: unknown[];
  aggregate?: unknown;
  history?: unknown[];
  trends?: unknown[];
  settlement?: unknown[];
  raw?: unknown;
  master?: { id: string } | null;
  charge?: Record<string, unknown> | null;
  prior?: { id: string } | null;
  updated?: number;
} = {}) {
  const findMany = jest.fn().mockResolvedValue(overrides.list ?? []);
  const tx = {
    user: { findFirst: jest.fn().mockResolvedValue(overrides.master ?? null) },
    $queryRaw: jest.fn().mockResolvedValue([]),
    subscription: { findMany },
    subscriptionCharge: {
      findUnique: jest.fn().mockResolvedValue(overrides.charge ?? null),
      updateMany: jest.fn().mockResolvedValue({ count: overrides.updated ?? 1 }),
    },
    subscriptionEvent: {
      findFirst: jest.fn().mockResolvedValue(overrides.prior ?? null),
      create: jest.fn().mockResolvedValue({ id: 'event-1', createdAt: NOW }),
    },
  };
  const queryRaw = jest.fn((sql: TemplateStringsArray) => {
    const text = sql.join(' ');
    if (text.includes('charge_review')) return Promise.resolve(overrides.flags ?? []);
    if (text.includes('WITH months AS')) return Promise.resolve(overrides.trends ?? []);
    if (text.includes('renewals')) return Promise.resolve(overrides.history ?? []);
    return Promise.resolve(overrides.settlement ?? []);
  });
  const prisma = {
    subscription: {
      findMany,
      groupBy: jest.fn().mockResolvedValue(overrides.groupBy ?? []),
    },
    subscriptionPeriod: {
      aggregate: jest.fn().mockResolvedValue(overrides.aggregate ?? { _sum: { amountMinor: 0n } }),
    },
    subscriptionCharge: {
      findMany: jest.fn().mockResolvedValue(overrides.charges ?? []),
      findUnique: tx.subscriptionCharge.findUnique,
      updateMany: tx.subscriptionCharge.updateMany,
    },
    subscriptionEvent: {
      create: jest.fn().mockResolvedValue({ id: 'incident-1', createdAt: NOW }),
    },
    $queryRaw: queryRaw,
    $transaction: jest.fn((arg: unknown) =>
      Array.isArray(arg)
        ? Promise.all(arg as Promise<unknown>[])
        : (arg as (client: unknown) => unknown)(tx),
    ),
  };
  return {
    service: new BillingAdminService(prisma as unknown as PrismaService),
    prisma,
    tx,
    queryRaw,
  };
}

describe('BillingAdminService — cartera', () => {
  it('marca gracia antes del límite y mora después, y suma solo la deuda en la moneda del contrato', async () => {
    const end = PAST_CYCLE_END;
    const items: BillingListItem[] = [
      billingListItem({
        id: 'sub-1',
        currentPeriodEnd: end,
        periods: [
          { id: 'p-1', amountMinor: BASIC_MONTHLY_MINOR, currency: CURRENCY, dueAt: end },
          { id: 'p-2', amountMinor: 10_000n, currency: FOREIGN_CURRENCY, dueAt: end },
        ],
        events: [{ createdAt: NOW, metadata: { category: 'transfer' } }],
      }),
      billingListItem({
        id: 'sub-2',
        status: 'expired',
        currentPeriodEnd: null,
        periods: [{ id: 'p-3', amountMinor: 0n, currency: CURRENCY, dueAt: end }],
      }),
    ];
    const { service, prisma } = build({ list: items });

    const inGrace = await service.list(undefined, new Date(end.getTime() + DAY_MS));

    expect(inGrace.rows).toEqual([
      expect.objectContaining({
        id: 'sub-1',
        status: 'grace',
        paymentPeriodId: 'p-1',
        debt: '49900',
        venue: VENUE_NAME,
        incident: { createdAt: NOW, metadata: { category: 'transfer' } },
        grace: new Date(end.getTime() + 7 * DAY_MS),
      }),
      expect.objectContaining({
        id: 'sub-2',
        status: 'expired',
        paymentPeriodId: null,
        debt: '0',
      }),
    ]);
    expect(inGrace.next).toBeNull();
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });

    const overdue = await service.list('sub-0', new Date(end.getTime() + 8 * DAY_MS));
    expect(overdue.rows[0].status).toBe('overdue');
    expect(prisma.subscription.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { gt: 'sub-0' } } }),
    );
  });

  it('pagina con el último id de la página', async () => {
    const items = Array.from({ length: 51 }, (_, index) =>
      billingListItem({
        id: `sub-${String(index).padStart(3, '0')}`,
        currentPeriodEnd: null,
        periods: [],
      }),
    );
    const { service } = build({ list: items });

    const page = await service.list();

    expect(page.rows).toHaveLength(50);
    expect(page.next).toBe('sub-049');
    expect(page.rows[0]).toMatchObject({ status: 'active', debt: '0', grace: null });
  });
});

describe('BillingAdminService — intentos', () => {
  it('marca revisiones, método, motivo y comprobación manual de cada intento', async () => {
    const rows = [
      adminChargeRow({
        id: 'c-1',
        status: 'declined',
        providerRef: RECONCILIATION_REFERENCE,
        providerTransactionId: 'tx-1',
        statementFeeMinor: 1_000n,
      }),
      adminChargeRow({ id: 'c-2', status: 'failed', providerStatus: 'verified_transfer' }),
      adminChargeRow({ id: 'c-3', status: 'paid', providerRef: 'ref-3' }),
    ];
    const { service, prisma } = build({
      charges: rows,
      flags: [
        { id: 'c-1', category: 'duplicate' },
        { id: 'c-1', category: 'refund' },
      ],
    });

    const page = await service.attempts(SUBSCRIPTION_ID, 'c-0');

    expect(prisma.subscriptionCharge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: { id: 'c-0' }, skip: 1 }),
    );
    expect(page.rows).toEqual([
      expect.objectContaining({
        id: 'c-1',
        reviews: ['duplicate', 'refund'],
        canCheck: false,
        method: 'DaviPay',
        reason: 'Rechazado por el proveedor',
        amountMinor: '49900',
        statementFeeMinor: '1000',
      }),
      expect.objectContaining({
        id: 'c-2',
        reviews: [],
        canCheck: true,
        method: 'Transferencia verificada',
        reason: 'Intento fallido',
        statementFeeMinor: null,
      }),
      expect.objectContaining({
        id: 'c-3',
        canCheck: false,
        method: 'DaviPay',
        reason: null,
      }),
    ]);
    expect(page.next).toBeNull();
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('no consulta revisiones sin filas y pagina intentos de más de una página', async () => {
    const empty = build();
    await expect(empty.service.attempts(SUBSCRIPTION_ID)).resolves.toEqual({
      rows: [],
      next: null,
    });
    expect(empty.prisma.$queryRaw).not.toHaveBeenCalled();

    const many = build({
      charges: Array.from({ length: 51 }, (_, index) =>
        adminChargeRow({ id: `c-${String(index).padStart(3, '0')}` }),
      ),
    });
    const page = await many.service.attempts(SUBSCRIPTION_ID);
    expect(page.rows).toHaveLength(50);
    expect(page.next).toBe('c-049');
  });
});

describe('BillingAdminService — incidencias, revisiones y comisiones', () => {
  it('registra una incidencia con su actor', async () => {
    const { service, prisma } = build();

    await expect(service.incident(SUBSCRIPTION_ID, ACTOR_ID, 'transfer')).resolves.toEqual({
      id: 'incident-1',
      createdAt: NOW,
    });
    expect(prisma.subscriptionEvent.create).toHaveBeenCalledWith({
      data: {
        subscriptionId: SUBSCRIPTION_ID,
        actorUserId: ACTOR_ID,
        type: 'billing_incident',
        metadata: { category: 'transfer' },
      },
      select: { id: true, createdAt: true },
    });
  });

  it('solo el Maestro revisa un pago confirmado y la revisión es idempotente', async () => {
    const forbidden = build();
    await expect(
      forbidden.service.reportCharge(CHARGE_ID, ACTOR_ID, 'duplicate'),
    ).rejects.toMatchObject({ status: 403, code: 'MASTER_REQUIRED' });

    const notPaid = build({
      master: { id: ACTOR_ID },
      charge: { id: CHARGE_ID, subscriptionId: SUBSCRIPTION_ID, status: 'pending' },
    });
    await expect(
      notPaid.service.reportCharge(CHARGE_ID, ACTOR_ID, 'duplicate'),
    ).rejects.toMatchObject({ status: 409, code: 'INVALID_CHARGE_REVIEW' });

    const missing = build({ master: { id: ACTOR_ID }, charge: null });
    await expect(
      missing.service.reportCharge(CHARGE_ID, ACTOR_ID, 'duplicate'),
    ).rejects.toMatchObject({ status: 409, code: 'INVALID_CHARGE_REVIEW' });

    const prior = build({
      master: { id: ACTOR_ID },
      charge: { id: CHARGE_ID, subscriptionId: SUBSCRIPTION_ID, status: 'paid' },
      prior: { id: 'event-prior' },
    });
    await expect(
      prior.service.reportCharge(CHARGE_ID, ACTOR_ID, 'refund'),
    ).resolves.toEqual({ id: 'event-prior' });
    expect(prior.tx.subscriptionEvent.create).not.toHaveBeenCalled();

    const fresh = build({
      master: { id: ACTOR_ID },
      charge: { id: CHARGE_ID, subscriptionId: SUBSCRIPTION_ID, status: 'paid_unmatched' },
      prior: null,
    });
    await expect(
      fresh.service.reportCharge(CHARGE_ID, ACTOR_ID, 'duplicate'),
    ).resolves.toEqual({ id: 'event-1', createdAt: NOW });
    expect(fresh.tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: {
        subscriptionId: SUBSCRIPTION_ID,
        actorUserId: ACTOR_ID,
        type: 'charge_review',
        metadata: { chargeId: CHARGE_ID, category: 'duplicate' },
      },
      select: { id: true, createdAt: true },
    });
  });
});

describe('BillingAdminService — comisión del extracto', () => {
  it('rechaza a quien no es Maestro y los datos inválidos', async () => {
    const forbidden = build();
    await expect(
      forbidden.service.recordFee(CHARGE_ID, ACTOR_ID, '1000', null),
    ).rejects.toMatchObject({ status: 403, code: 'MASTER_REQUIRED' });

    const invalid: Array<[Record<string, unknown> | null, string, string | null]> = [
      [null, '1000', null],
      [{ ...paidStatementCharge, status: 'pending' }, '1000', null],
      [{ ...paidStatementCharge, currency: FOREIGN_CURRENCY }, '1000', null],
      [paidStatementCharge, '-1', null],
      [paidStatementCharge, '50000', null],
    ];
    for (const [charge, amount, previous] of invalid) {
      const { service } = build({ master: { id: ACTOR_ID }, charge });
      await expect(
        service.recordFee(CHARGE_ID, ACTOR_ID, amount, previous),
      ).rejects.toMatchObject({ status: 409, code: 'INVALID_STATEMENT_FEE' });
    }
  });

  it('no reescribe la misma comisión y exige la versión anterior al corregir', async () => {
    const same = build({
      master: { id: ACTOR_ID },
      charge: { ...paidStatementCharge, statementFeeMinor: 1_000n },
    });
    await expect(
      same.service.recordFee(CHARGE_ID, ACTOR_ID, '1000', '999'),
    ).resolves.toEqual({ statementFeeMinor: '1000' });
    expect(same.tx.subscriptionCharge.updateMany).not.toHaveBeenCalled();

    const stale = build({ master: { id: ACTOR_ID }, charge: paidStatementCharge, updated: 0 });
    await expect(
      stale.service.recordFee(CHARGE_ID, ACTOR_ID, '1000', '999'),
    ).rejects.toMatchObject({ status: 409, code: 'FEE_CHANGED' });
  });

  it('registra la comisión inicial y la corrección con su rastro', async () => {
    const initial = build({ master: { id: ACTOR_ID }, charge: paidStatementCharge });
    await expect(
      initial.service.recordFee(CHARGE_ID, ACTOR_ID, '0', null),
    ).resolves.toEqual({ statementFeeMinor: '0' });
    expect(initial.tx.subscriptionCharge.updateMany).toHaveBeenCalledWith({
      where: { id: CHARGE_ID, status: 'paid', statementFeeMinor: null },
      data: { statementFeeMinor: 0n },
    });
    expect(initial.tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: {
        subscriptionId: SUBSCRIPTION_ID,
        actorUserId: ACTOR_ID,
        type: 'statement_fee_recorded',
        metadata: { chargeId: CHARGE_ID, previous: null, amount: '0' },
      },
    });

    const correction = build({ master: { id: ACTOR_ID }, charge: paidStatementCharge });
    await expect(
      correction.service.recordFee(CHARGE_ID, ACTOR_ID, '1500', '1000'),
    ).resolves.toEqual({ statementFeeMinor: '1500' });
    expect(correction.tx.subscriptionCharge.updateMany).toHaveBeenCalledWith({
      where: { id: CHARGE_ID, status: 'paid', statementFeeMinor: 1_000n },
      data: { statementFeeMinor: 1_500n },
    });
  });
});

describe('BillingAdminService — indicadores', () => {
  it('calcula MRR, ARR, ARPU, deuda y liquidación sobre los contratos activos', async () => {
    const { service, queryRaw } = build({
      groupBy: [
        { periodicity: 'monthly', _sum: { priceMinor: 100n }, _count: { _all: 1 } },
        { periodicity: 'quarterly', _sum: { priceMinor: null }, _count: { _all: 1 } },
        { periodicity: 'yearly', _sum: { priceMinor: 200n }, _count: { _all: 1 } },
      ],
      aggregate: { _sum: { amountMinor: 500n } },
      history: [{ month: '2026-12', renewals: 1, renewed: 1, rejected: 0, recovered: 0, retried: 0, retryPaid: 0, collected: '49900' }],
      trends: [{ month: '2026-12', opening: 1, cancelled: 0, eligible: 0, converted: 0 }],
      settlement: [{ gross: '49900', fees: '1000', net: '48900', missing: 0 }],
    });

    const metrics = await service.metrics(NOW);

    // arr = 100*12 + 0*4 + 200*1 = 1400; count = 3; divisor = 36
    expect(metrics).toMatchObject({
      arr: '1400',
      mrr: '117',
      arpu: '39',
      count: 3,
      debt: '500',
      settlement: { gross: '49900', fees: '1000', net: '48900', missing: 0 },
    });
    expect(metrics.history).toHaveLength(1);
    expect(metrics.trends).toHaveLength(1);

    const trendsSql = queryRaw.mock.calls
      .map(([sql]) => (sql as TemplateStringsArray).join(' '))
      .find((text) => text.includes('WITH months AS'));
    expect(trendsSql).toContain(
      'p.starts_at<=start_at AND p.ends_at>start_at AND p.paid_at<=start_at',
    );
  });

  it('sin contratos activos no calcula ARPU', async () => {
    const { service } = build({ groupBy: [], settlement: [] });

    const metrics = await service.metrics(NOW);

    expect(metrics).toMatchObject({ arr: '0', mrr: '0', arpu: null, count: 0, debt: '0' });
    expect(metrics.settlement).toBeUndefined();
  });
});
