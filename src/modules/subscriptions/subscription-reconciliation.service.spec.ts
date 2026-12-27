import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService } from '@/config/app-config.service';
import type { PaymentGateway } from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
import { SubscriptionReconciliationService } from './subscription-reconciliation.service';

/**
 * Conciliación de referencias conocidas: consulta al proveedor y solo cuenta
 * el resultado; el Maestro puede pedir la verificación manual de un intento.
 */

const ACTOR_ID = '9d1c3b2a-5e4f-4a6b-8c7d-1e2f3a4b5c6d';
const SUBSCRIPTION_ID = '0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b';
const CHARGE_ID = '2b6c5d4e-3f4a-4b5c-8d6e-7f8a9b0c1d2e';
const NOW = new Date('2027-01-05T00:00:00.000Z');

function chargeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CHARGE_ID,
    reference: 'sub_ref',
    providerRef: 'ref-1',
    providerTransactionId: null,
    subscriptionId: SUBSCRIPTION_ID,
    amountMinor: 49_900n,
    currency: 'COP',
    ...overrides,
  };
}

function confirmation(reference: string, overrides: Record<string, unknown> = {}) {
  return {
    reference,
    providerRef: 'ref-1',
    providerTransactionId: 'tx-1',
    rawStatus: 'Aceptada',
    status: 'approved',
    amountMinor: 49_900n,
    currency: 'COP',
    test: true,
    ...overrides,
  };
}

interface Options {
  master?: { id: string } | null;
  charge?: Record<string, unknown> | null;
  unverified?: number;
  pages?: Array<Array<Record<string, unknown>>>;
  lookup?: jest.Mock;
}

function build(options: Options = {}) {
  const pages = [...(options.pages ?? [[]])];
  const events: Array<Record<string, unknown>> = [];
  const prisma = {
    user: {
      findFirst: jest.fn().mockResolvedValue(
        options.master === undefined ? { id: ACTOR_ID } : options.master,
      ),
    },
    subscriptionCharge: {
      findFirst: jest
        .fn()
        .mockResolvedValue(options.charge === undefined ? chargeRow() : options.charge),
      count: jest.fn().mockResolvedValue(options.unverified ?? 0),
      findMany: jest.fn(async () => pages.shift() ?? []),
    },
    subscriptionEvent: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        events.push(data);
        return data;
      }),
    },
  };
  const config = { davipayConfig: { testMode: true }, env: {} };
  const lookupTransaction =
    options.lookup ?? jest.fn().mockResolvedValue(null);
  const gateway = { lookupTransaction };
  const logger = { raw: { info: jest.fn(), warn: jest.fn() } };
  const service = new SubscriptionReconciliationService(
    prisma as unknown as PrismaService,
    config as unknown as AppConfigService,
    logger as unknown as AppLogger,
    gateway as unknown as PaymentGateway,
  );
  return { service, prisma, logger, lookupTransaction, events };
}

describe('SubscriptionReconciliationService — verificación manual', () => {
  it('solo el Maestro consulta una referencia y exige un intento conciliable', async () => {
    await expect(
      build({ master: null }).service.checkMissing(CHARGE_ID, ACTOR_ID, 'ref-1', NOW),
    ).rejects.toMatchObject({ status: 403, code: 'MASTER_REQUIRED' });

    await expect(
      build({ charge: null }).service.checkMissing(CHARGE_ID, ACTOR_ID, 'ref-1', NOW),
    ).rejects.toMatchObject({ status: 409, code: 'CHARGE_CHANGED' });
  });

  it('registra la solicitud, consulta al proveedor y registra el resultado', async () => {
    const unavailable = build();
    await expect(
      unavailable.service.checkMissing(CHARGE_ID, ACTOR_ID, 'ref-1', NOW),
    ).resolves.toEqual({ result: 'unavailable' });
    expect(unavailable.prisma.subscriptionCharge.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: CHARGE_ID,
          status: { in: ['pending', 'failed'] },
          providerTransactionId: null,
          providerRef: null,
        }),
      }),
    );
    expect(unavailable.events).toEqual([
      {
        subscriptionId: SUBSCRIPTION_ID,
        actorUserId: ACTOR_ID,
        type: 'provider_verification_requested',
        metadata: { chargeId: CHARGE_ID },
      },
      {
        subscriptionId: SUBSCRIPTION_ID,
        actorUserId: ACTOR_ID,
        type: 'provider_verification_finished',
        metadata: { chargeId: CHARGE_ID, result: 'unavailable' },
      },
    ]);

    const mismatch = build({
      lookup: jest.fn().mockResolvedValue(confirmation('otra_factura')),
    });
    await expect(
      mismatch.service.checkMissing(CHARGE_ID, ACTOR_ID, 'ref-1', NOW),
    ).resolves.toEqual({ result: 'mismatch' });

    const pending = build({
      lookup: jest.fn().mockResolvedValue(
        confirmation('sub_ref', { providerTransactionId: null, status: 'pending' }),
      ),
    });
    await expect(
      pending.service.checkMissing(CHARGE_ID, ACTOR_ID, 'ref-1', NOW),
    ).resolves.toEqual({ result: 'pending' });
  });
});

describe('SubscriptionReconciliationService — pasada programada', () => {
  it('cuenta cada resultado, alerta en los anómalos y reporta las sesiones sin referencia', async () => {
    const lookup = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(confirmation('otra_factura', { providerRef: 'ref-2' }))
      .mockResolvedValueOnce(
        confirmation('sub_ref', {
          providerRef: 'ref-3',
          providerTransactionId: null,
          status: 'pending',
        }),
      )
      .mockRejectedValueOnce(new Error('proveedor caído'));

    const charges = [
      chargeRow({ id: 'c-1', reference: 'sub_1', providerRef: 'ref-1' }),
      chargeRow({ id: 'c-2', reference: 'sub_2', providerRef: 'ref-2' }),
      chargeRow({ id: 'c-3', reference: 'sub_ref', providerRef: 'ref-3' }),
      chargeRow({ id: 'c-4', reference: 'sub_4', providerRef: 'ref-4' }),
    ];
    const { service, prisma, logger } = build({ unverified: 2, pages: [charges], lookup });

    const report = await service.run(NOW);

    expect(report).toEqual({
      processed: 0,
      mismatch: 1,
      pending: 1,
      unavailable: 1,
      errors: 1,
      unverified: 2,
    });
    expect(prisma.subscriptionCharge.count).toHaveBeenCalledWith({
      where: {
        status: 'pending',
        providerRef: null,
        updatedAt: { lte: new Date(NOW.getTime() - 86_400_000) },
      },
    });
    expect(prisma.subscriptionCharge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'pending', providerRef: { not: null } },
        orderBy: { id: 'asc' },
        take: 50,
      }),
    );
    expect(logger.raw.warn).toHaveBeenCalledWith(
      { chargeId: 'c-1', result: 'unavailable' },
      'subscription_reconciliation_alert',
    );
    expect(logger.raw.warn).toHaveBeenCalledWith(
      { chargeId: 'c-2', result: 'mismatch' },
      'subscription_reconciliation_alert',
    );
    expect(logger.raw.warn).toHaveBeenCalledWith(
      { chargeId: 'c-4', result: 'error' },
      'subscription_reconciliation_alert',
    );
    expect(logger.raw.warn).toHaveBeenCalledWith(report, 'subscription_unverified_sessions');
    expect(logger.raw.info).toHaveBeenCalledWith(report, 'subscription_reconciliation');
  });

  it('sin pendientes sin referencia no alerta y paginado recorre de 50 en 50', async () => {
    const charges = Array.from({ length: 50 }, (_, index) =>
      chargeRow({ id: `c-${String(index).padStart(3, '0')}`, providerRef: `ref-${index}` }),
    );
    const { service, prisma, logger } = build({ unverified: 0, pages: [charges, []] });

    const report = await service.run(NOW);

    expect(report).toEqual({
      processed: 0,
      mismatch: 0,
      pending: 0,
      unavailable: 50,
      errors: 0,
      unverified: 0,
    });
    expect(prisma.subscriptionCharge.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.subscriptionCharge.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { gt: 'c-049' } }),
      }),
    );
    expect(logger.raw.warn).not.toHaveBeenCalledWith(
      expect.anything(),
      'subscription_unverified_sessions',
    );
  });
});
