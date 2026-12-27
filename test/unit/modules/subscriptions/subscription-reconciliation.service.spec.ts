import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService } from '@/config/app-config.service';
import type {
  PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  gatewayConfirmation,
  RECONCILIATION_ACTOR as ACTOR_ID,
  RECONCILIATION_NOW as NOW,
  RECONCILIATION_REFERENCE as REFERENCE,
  reconciliationCharge,
} from './mocks/subscription-reconciliation.mock';
import {
  CHARGE_ID,
  CHARGE_REFERENCE,
  SUBSCRIPTION_ID,
} from './mocks/subscription-fixtures';
import {
  SubscriptionReconciliationService,
} from '@/modules/subscriptions/subscription-reconciliation.service';

/**
 * Conciliación de referencias conocidas: consulta al proveedor y solo cuenta
 * el resultado; el Maestro puede pedir la verificación manual de un intento.
 */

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
        .mockResolvedValue(options.charge === undefined ? reconciliationCharge() : options.charge),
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
      build({ master: null }).service.checkMissing(CHARGE_ID, ACTOR_ID, REFERENCE, NOW),
    ).rejects.toMatchObject({ status: 403, code: 'MASTER_REQUIRED' });

    await expect(
      build({ charge: null }).service.checkMissing(CHARGE_ID, ACTOR_ID, REFERENCE, NOW),
    ).rejects.toMatchObject({ status: 409, code: 'CHARGE_CHANGED' });
  });

  it('registra la solicitud, consulta al proveedor y registra el resultado', async () => {
    const unavailable = build();
    await expect(
      unavailable.service.checkMissing(CHARGE_ID, ACTOR_ID, REFERENCE, NOW),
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
      lookup: jest.fn().mockResolvedValue(gatewayConfirmation('otra_factura')),
    });
    await expect(
      mismatch.service.checkMissing(CHARGE_ID, ACTOR_ID, REFERENCE, NOW),
    ).resolves.toEqual({ result: 'mismatch' });

    const pending = build({
      lookup: jest.fn().mockResolvedValue(
        gatewayConfirmation(CHARGE_REFERENCE, { providerTransactionId: null, status: 'pending' }),
      ),
    });
    await expect(
      pending.service.checkMissing(CHARGE_ID, ACTOR_ID, REFERENCE, NOW),
    ).resolves.toEqual({ result: 'pending' });
  });
});

describe('SubscriptionReconciliationService — pasada programada', () => {
  it('cuenta cada resultado, alerta en los anómalos y reporta las sesiones sin referencia', async () => {
    const lookup = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(gatewayConfirmation('otra_factura', { providerRef: 'ref-2' }))
      .mockResolvedValueOnce(
        gatewayConfirmation(CHARGE_REFERENCE, {
          providerRef: 'ref-3',
          providerTransactionId: null,
          status: 'pending',
        }),
      )
      .mockRejectedValueOnce(new Error('proveedor caído'));

    const charges = [
      reconciliationCharge({ id: 'c-1', reference: 'sub_1', providerRef: REFERENCE }),
      reconciliationCharge({ id: 'c-2', reference: 'sub_2', providerRef: 'ref-2' }),
      reconciliationCharge({ id: 'c-3', reference: CHARGE_REFERENCE, providerRef: 'ref-3' }),
      reconciliationCharge({ id: 'c-4', reference: 'sub_4', providerRef: 'ref-4' }),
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
      reconciliationCharge({ id: `c-${String(index).padStart(3, '0')}`, providerRef: `ref-${index}` }),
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
