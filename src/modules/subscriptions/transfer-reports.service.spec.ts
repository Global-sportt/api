import { Prisma, SubscriptionPeriodStatus, SubscriptionStatus } from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService } from '@/config/app-config.service';
import type { MailTransport } from '@/modules/auth/services/mail-transport.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  approvePaidPeriod,
  lockCharge,
} from './subscriptions-confirmations.service';
import { TransferReportsService } from './transfer-reports.service';

jest.mock('./subscriptions-confirmations.service', () => ({
  approvePaidPeriod: jest.fn(),
  lockCharge: jest.fn(),
}));

const approve = approvePaidPeriod as jest.MockedFunction<typeof approvePaidPeriod>;
const lock = lockCharge as jest.MockedFunction<typeof lockCharge>;

/**
 * Transferencias del Maestro: el reporte no salda; la aprobación registra el
 * ingreso verificado y solo lo aplica al contrato si el período sigue pagable.
 */

const VENUE = '7c9e2a10-3b4d-4f6a-8e1c-2d3f4a5b6c7d';
const SUBSCRIPTION_ID = '0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b';
const PERIOD_ID = '3f1d2c3b-4a59-4687-9a0b-1c2d3e4f5a6b';
const REPORT_ID = 'aa7a2b1c-3d4e-4f5a-8b6c-7d8e9f0a1b2c';
const ACTOR_ID = '9d1c3b2a-5e4f-4a6b-8c7d-1e2f3a4b5c6d';
const NOW = new Date('2027-01-05T00:00:00.000Z');
const PERIOD_START = new Date('2027-01-01T00:00:00.000Z');

interface LockedPeriod {
  id: string;
  amountMinor: bigint;
  currency: string;
  subscriptionId: string;
  status: SubscriptionPeriodStatus;
  startsAt: Date;
  subscription: { status: SubscriptionStatus; currentPeriodEnd: Date | null };
}

function lockedPeriod(overrides: Partial<LockedPeriod> = {}): LockedPeriod {
  return {
    id: PERIOD_ID,
    amountMinor: 49_900n,
    currency: 'COP',
    subscriptionId: SUBSCRIPTION_ID,
    status: SubscriptionPeriodStatus.pending,
    startsAt: PERIOD_START,
    subscription: { status: SubscriptionStatus.active, currentPeriodEnd: PERIOD_START },
    ...overrides,
  };
}

function reportRow(overrides: Record<string, unknown> = {}) {
  return {
    id: REPORT_ID,
    periodId: PERIOD_ID,
    bankReference: 'TRF001',
    amountMinor: 49_900n,
    currency: 'COP',
    status: 'pending',
    ...overrides,
  };
}

interface Options {
  period?: LockedPeriod | null;
  report?: Record<string, unknown> | null;
  previous?: Record<string, unknown> | null;
  master?: { id: string } | null;
  activeCharge?: { id: string } | null;
  lastAttempt?: { attempt: number } | null;
  updateCount?: number;
  updatedReports?: Array<Record<string, unknown>>;
  pendingReports?: Array<Record<string, unknown>>;
  masters?: Array<{ email: string }>;
  mailConfigured?: boolean;
  deliverError?: Error;
  usersError?: Error;
}

function build(options: Options = {}) {
  const period = options.period === undefined ? lockedPeriod() : options.period;
  const report = options.report === undefined ? reportRow() : options.report;
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: PERIOD_ID }]),
    user: {
      findFirst: jest.fn().mockResolvedValue(
        options.master === undefined ? { id: ACTOR_ID } : options.master,
      ),
    },
    subscriptionPeriod: {
      findFirst: jest.fn().mockResolvedValue(
        period ? { subscriptionId: period.subscriptionId } : null,
      ),
      findUniqueOrThrow: jest.fn().mockResolvedValue(period),
    },
    subscriptionTransferReport: {
      findUnique: jest
        .fn()
        .mockResolvedValueOnce(report ? { periodId: report.periodId } : null)
        .mockResolvedValue(report),
      findFirst: jest.fn().mockResolvedValue(options.previous ?? null),
      create: jest.fn().mockResolvedValue({ id: REPORT_ID }),
      updateMany: jest.fn().mockResolvedValue({ count: options.updateCount ?? 1 }),
    },
    subscriptionCharge: {
      findFirst: jest.fn(async ({ where }: { where: { OR?: unknown } }) =>
        where.OR ? (options.activeCharge ?? null) : (options.lastAttempt ?? null),
      ),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => data),
    },
    subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
  };
  const deliverStrict = jest.fn(async () => {
    if (options.deliverError) throw options.deliverError;
  });
  const mail = { isConfigured: options.mailConfigured ?? false, deliverStrict };
  const logger = { raw: { warn: jest.fn(), info: jest.fn() } };
  const config = { env: { WEB_APP_URL: 'https://web.test' } };
  const prisma = {
    $transaction: jest.fn(async (callback: (client: unknown) => unknown) => callback(tx)),
    user: {
      findFirst: tx.user.findFirst,
      findMany: jest.fn(async () => {
        if (options.usersError) throw options.usersError;
        return options.masters ?? [];
      }),
    },
    subscriptionTransferReport: {
      findMany: jest.fn().mockResolvedValue(options.pendingReports ?? []),
    },
  };
  const service = new TransferReportsService(
    prisma as unknown as PrismaService,
    mail as unknown as MailTransport,
    config as unknown as AppConfigService,
    logger as unknown as AppLogger,
  );
  return { service, prisma, tx, mail, deliverStrict, logger };
}

beforeEach(() => {
  approve.mockReset().mockResolvedValue({ reason: null, planId: 'basic' });
  lock.mockReset().mockResolvedValue({ charge_id: 'bank-charge' } as never);
});

describe('TransferReportsService — reporte del propietario', () => {
  it('registra el reporte pendiente, su evento y avisa al Maestro', async () => {
    const { service, tx, deliverStrict } = build({
      masters: [{ email: 'master@example.test' }],
      mailConfigured: true,
    });

    await expect(service.report(VENUE, ACTOR_ID, PERIOD_ID, 'trf001')).resolves.toEqual({
      id: REPORT_ID,
      status: 'pending',
    });
    expect(tx.subscriptionPeriod.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: PERIOD_ID, subscription: { establishmentId: VENUE } },
      }),
    );
    expect(tx.subscriptionTransferReport.create).toHaveBeenCalledWith({
      data: { periodId: PERIOD_ID, bankReference: 'TRF001', amountMinor: 49_900n, currency: 'COP' },
    });
    expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: {
        subscriptionId: SUBSCRIPTION_ID,
        actorUserId: ACTOR_ID,
        type: 'transfer_reported',
        metadata: { reportId: REPORT_ID, periodId: PERIOD_ID },
      },
    });
    expect(deliverStrict).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'master@example.test',
        subject: 'Transferencia pendiente de revisión',
        html: expect.stringContaining('<p>'),
      }),
      expect.objectContaining({ notConfigured: 'SMTP_DISABLED', failed: 'MAIL_FAILED' }),
    );
  });

  it('reutiliza el reporte pendiente con la misma referencia y rechaza el resto', async () => {
    const same = build({
      previous: { id: 'report-prior', status: 'pending', bankReference: 'TRF001' },
    });
    await expect(same.service.report(VENUE, ACTOR_ID, PERIOD_ID, 'trf001')).resolves.toEqual({
      id: 'report-prior',
      status: 'pending',
    });
    expect(same.tx.subscriptionTransferReport.create).not.toHaveBeenCalled();
    expect(same.deliverStrict).not.toHaveBeenCalled();

    for (const previous of [
      { id: 'report-prior', status: 'pending', bankReference: 'OTRA' },
      { id: 'report-prior', status: 'approved', bankReference: 'TRF001' },
    ]) {
      const duplicate = build({ previous });
      await expect(
        duplicate.service.report(VENUE, ACTOR_ID, PERIOD_ID, 'TRF001'),
      ).rejects.toMatchObject({ status: 409, code: 'TRANSFER_REVIEW_CONFLICT' });
    }
  });

  it('rechaza un período inexistente o que no es pagable', async () => {
    const missing = build({ period: null });
    await expect(missing.service.report(VENUE, ACTOR_ID, PERIOD_ID, 'TRF001')).rejects.toMatchObject(
      { status: 404, code: 'PERIOD_NOT_FOUND' },
    );

    const invalid = [
      lockedPeriod({ status: SubscriptionPeriodStatus.paid }),
      lockedPeriod({ amountMinor: 0n }),
      lockedPeriod({ currency: 'USD' }),
      lockedPeriod({
        subscription: { status: SubscriptionStatus.expired, currentPeriodEnd: PERIOD_START },
      }),
      lockedPeriod({
        subscription: {
          status: SubscriptionStatus.active,
          currentPeriodEnd: new Date('2027-02-01T00:00:00.000Z'),
        },
      }),
    ];
    for (const period of invalid) {
      const { service } = build({ period });
      await expect(service.report(VENUE, ACTOR_ID, PERIOD_ID, 'TRF001')).rejects.toMatchObject({
        status: 409,
        code: 'TRANSFER_REVIEW_CONFLICT',
      });
    }
  });

  it('sin correo configurado o sin Maestros registra la alerta y no falla', async () => {
    const noMail = build();
    await expect(noMail.service.report(VENUE, ACTOR_ID, PERIOD_ID, 'TRF001')).resolves.toMatchObject({
      status: 'pending',
    });
    expect(noMail.logger.raw.warn).toHaveBeenCalledWith(
      { reportId: REPORT_ID },
      'transfer_alert_unavailable',
    );

    const noUsers = build({ mailConfigured: true, masters: [] });
    await noUsers.service.report(VENUE, ACTOR_ID, PERIOD_ID, 'TRF001');
    expect(noUsers.logger.raw.warn).toHaveBeenCalledWith(
      { reportId: REPORT_ID },
      'transfer_alert_unavailable',
    );

    const uncertain = build({
      mailConfigured: true,
      masters: [{ email: 'master@example.test' }],
      deliverError: new Error('smtp down'),
    });
    await uncertain.service.report(VENUE, ACTOR_ID, PERIOD_ID, 'TRF001');
    expect(uncertain.logger.raw.warn).toHaveBeenCalledWith(
      { reportId: REPORT_ID },
      'transfer_alert_uncertain',
    );

    const broken = build({ mailConfigured: true, usersError: new Error('db down') });
    await expect(broken.service.report(VENUE, ACTOR_ID, PERIOD_ID, 'TRF001')).resolves.toMatchObject({
      status: 'pending',
    });
    expect(broken.logger.raw.warn).toHaveBeenCalledWith(
      { reportId: REPORT_ID },
      'transfer_alert_failed',
    );
  });
});

describe('TransferReportsService — bandeja del Maestro', () => {
  it('solo el Maestro consulta la bandeja y la proyección sale del período', async () => {
    const forbidden = build({ master: null });
    await expect(forbidden.service.pending(ACTOR_ID)).rejects.toMatchObject({
      status: 403,
      code: 'MASTER_REQUIRED',
    });

    const { service, prisma } = build({
      pendingReports: [
        {
          id: REPORT_ID,
          bankReference: 'TRF001',
          amountMinor: 49_900n,
          currency: 'COP',
          createdAt: NOW,
          period: {
            status: SubscriptionPeriodStatus.pending,
            startsAt: PERIOD_START,
            subscription: { establishment: { name: 'Sede Centro' } },
          },
        },
      ],
    });

    await expect(service.pending(ACTOR_ID)).resolves.toEqual([
      expect.objectContaining({
        id: REPORT_ID,
        amountMinor: '49900',
        venue: 'Sede Centro',
        startsAt: PERIOD_START,
        periodStatus: SubscriptionPeriodStatus.pending,
      }),
    ]);
    expect(prisma.subscriptionTransferReport.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: 'pending' }, take: 100 }),
    );
  });
});

describe('TransferReportsService — decisión del Maestro', () => {
  it('exige Maestro, reporte existente y período existente', async () => {
    await expect(
      build({ master: null }).service.decide(ACTOR_ID, REPORT_ID, true, NOW),
    ).rejects.toMatchObject({ status: 403, code: 'MASTER_REQUIRED' });

    await expect(
      build({ report: null }).service.decide(ACTOR_ID, REPORT_ID, true, NOW),
    ).rejects.toMatchObject({ status: 404, code: 'TRANSFER_NOT_FOUND' });

    await expect(
      build({ period: null }).service.decide(ACTOR_ID, REPORT_ID, true, NOW),
    ).rejects.toMatchObject({ status: 404, code: 'PERIOD_NOT_FOUND' });
  });

  it('la misma decisión repetida es idempotente y la carrera de estado es conflicto', async () => {
    await expect(
      build({ report: reportRow({ status: 'approved' }) }).service.decide(
        ACTOR_ID,
        REPORT_ID,
        true,
        NOW,
      ),
    ).resolves.toEqual({ status: 'approved' });

    await expect(
      build({ report: reportRow({ status: 'rejected' }) }).service.decide(
        ACTOR_ID,
        REPORT_ID,
        false,
        NOW,
      ),
    ).resolves.toEqual({ status: 'rejected' });

    await expect(
      build({ updateCount: 0 }).service.decide(ACTOR_ID, REPORT_ID, false, NOW),
    ).rejects.toMatchObject({ status: 409, code: 'TRANSFER_REVIEW_CONFLICT' });
  });

  it('rechaza la aprobación con importe o moneda distintos al reporte', async () => {
    const amount = build({ report: reportRow({ amountMinor: 1n }) });
    await expect(amount.service.decide(ACTOR_ID, REPORT_ID, true, NOW)).rejects.toMatchObject({
      status: 409,
      code: 'TRANSFER_REVIEW_CONFLICT',
    });

    const currency = build({ report: reportRow({ currency: 'USD' }) });
    await expect(currency.service.decide(ACTOR_ID, REPORT_ID, true, NOW)).rejects.toMatchObject({
      status: 409,
      code: 'TRANSFER_REVIEW_CONFLICT',
    });
  });

  it('un rechazo cierra el reporte con su evento y sin tocar el contrato', async () => {
    const { service, tx } = build({ report: reportRow({ status: 'pending' }) });

    await expect(service.decide(ACTOR_ID, REPORT_ID, false, NOW)).resolves.toEqual({
      status: 'rejected',
    });

    expect(tx.subscriptionTransferReport.updateMany).toHaveBeenCalledWith({
      where: { id: REPORT_ID, status: 'pending' },
      data: { status: 'rejected', reviewedAt: NOW },
    });
    expect(tx.subscriptionCharge.create).not.toHaveBeenCalled();
    expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'transfer_rejected',
        metadata: expect.objectContaining({ reportId: REPORT_ID, periodId: PERIOD_ID }),
      }),
    });
    expect(approve).not.toHaveBeenCalled();
  });
});

describe('TransferReportsService — aprobación del ingreso verificado', () => {
  it('aplica el pago al contrato cuando el período sigue pagable', async () => {
    const { service, tx } = build();

    await expect(service.decide(ACTOR_ID, REPORT_ID, true, NOW)).resolves.toEqual({
      status: 'approved',
    });

    expect(tx.subscriptionCharge.create).toHaveBeenCalledWith({
      data: {
        periodId: PERIOD_ID,
        subscriptionId: SUBSCRIPTION_ID,
        reference: 'bank_' + REPORT_ID,
        amountMinor: 49_900n,
        currency: 'COP',
        attempt: 1,
      },
    });
    expect(lock).toHaveBeenCalledWith(tx, 'bank_' + REPORT_ID);
    expect(approve).toHaveBeenCalledWith(tx, { charge_id: 'bank-charge' }, NOW, {
      providerStatus: 'verified_transfer',
    });
    expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'transfer_approved',
        metadata: expect.objectContaining({ reportId: REPORT_ID, periodId: PERIOD_ID }),
      }),
    });
  });

  it('continúa el intento desde el último número del período', async () => {
    const { service, tx } = build({ lastAttempt: { attempt: 3 } });

    await service.decide(ACTOR_ID, REPORT_ID, true, NOW);

    expect(tx.subscriptionCharge.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ attempt: 4 }),
    });
  });

  it('rechaza la aprobación si ya hay un cobro vivo o si el período lo superó', async () => {
    await expect(
      build({ activeCharge: { id: 'paid-charge' } }).service.decide(ACTOR_ID, REPORT_ID, true, NOW),
    ).rejects.toMatchObject({ status: 409, code: 'TRANSFER_REVIEW_CONFLICT' });

    approve.mockResolvedValueOnce({ reason: 'period_superseded', planId: null });
    await expect(build().service.decide(ACTOR_ID, REPORT_ID, true, NOW)).rejects.toMatchObject({
      status: 409,
      code: 'TRANSFER_REVIEW_CONFLICT',
    });
  });

  it('un período cerrado conserva el ingreso sin aplicar y su evento de conciliación', async () => {
    const { service, tx } = build({
      period: lockedPeriod({
        status: SubscriptionPeriodStatus.skipped,
        subscription: { status: SubscriptionStatus.expired, currentPeriodEnd: PERIOD_START },
      }),
    });

    await expect(service.decide(ACTOR_ID, REPORT_ID, true, NOW)).resolves.toEqual({
      status: 'approved',
    });

    expect(approve).not.toHaveBeenCalled();
    expect(tx.subscriptionCharge.create).toHaveBeenCalledWith({
      data: {
        periodId: PERIOD_ID,
        subscriptionId: SUBSCRIPTION_ID,
        reference: 'bank_' + REPORT_ID,
        amountMinor: 49_900n,
        currency: 'COP',
        attempt: 1,
        status: 'paid_unmatched',
        confirmedAt: NOW,
        providerStatus: 'verified_transfer',
      },
    });
    expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
      data: {
        subscriptionId: SUBSCRIPTION_ID,
        actorUserId: null,
        type: 'payment_requires_reconciliation',
        metadata: {
          reference: 'bank_' + REPORT_ID,
          reason: 'period_closed',
          periodId: PERIOD_ID,
          reportId: REPORT_ID,
          amountMinor: '49900',
        },
      },
    });
  });

  it('convierte la violación de unicidad en conflicto de revisión', async () => {
    const duplicate = new Prisma.PrismaClientKnownRequestError('TRF001 repetida', {
      code: 'P2002',
      clientVersion: '6.19.3',
    });
    const { service, tx } = build();
    tx.subscriptionTransferReport.updateMany.mockRejectedValueOnce(duplicate);

    await expect(service.decide(ACTOR_ID, REPORT_ID, true, NOW)).rejects.toMatchObject({
      status: 409,
      code: 'TRANSFER_REVIEW_CONFLICT',
    });

    const other = new Error('otra falla');
    const failing = build();
    failing.tx.subscriptionTransferReport.updateMany.mockRejectedValueOnce(other);
    await expect(failing.service.decide(ACTOR_ID, REPORT_ID, true, NOW)).rejects.toBe(other);
  });
});
