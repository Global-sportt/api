import {
  Prisma,
  SubscriptionPeriodStatus,
  SubscriptionStatus,
} from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService } from '@/config/app-config.service';
import type {
  MailTransport,
} from '@/modules/auth/services/mail-transport.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  BANK_REFERENCE,
  BANK_REFERENCE_INPUT,
  lockedPeriod,
  type LockedPeriod,
  MASTERS,
  NEXT_CYCLE_START,
  pendingTransferReport,
  TRANSFER_ACTOR as ACTOR_ID,
  TRANSFER_NOW as NOW,
  TRANSFER_PERIOD_START as PERIOD_START,
  TRANSFER_VENUE as VENUE,
  transferReportRow,
} from './mocks/transfer-reports.mock';
import {
  BASIC_MONTHLY_MINOR,
  CURRENCY,
  FOREIGN_CURRENCY,
  PERIOD_ID,
  REPORT_ID,
  SUBSCRIPTION_ID,
  VENUE_NAME,
  WEB_APP_URL,
} from './mocks/subscription-fixtures';
import {
  approvePaidPeriod,
  lockCharge,
} from '@/modules/subscriptions/subscriptions-confirmations.service';
import {
  TransferReportsService,
} from '@/modules/subscriptions/transfer-reports.service';

jest.mock(
  '@/modules/subscriptions/subscriptions-confirmations.service',
  () => ({
    approvePaidPeriod: jest.fn(),
    lockCharge: jest.fn(),
  }),
);

const approve = approvePaidPeriod as jest.MockedFunction<typeof approvePaidPeriod>;
const lock = lockCharge as jest.MockedFunction<typeof lockCharge>;

/**
 * Transferencias del Maestro: el reporte no salda; la aprobación registra el
 * ingreso verificado y solo lo aplica al contrato si el período sigue pagable.
 */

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
  const report = options.report === undefined ? transferReportRow() : options.report;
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
  const config = { env: { WEB_APP_URL } };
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
      masters: MASTERS,
      mailConfigured: true,
    });

    await expect(service.report(VENUE, ACTOR_ID, PERIOD_ID, BANK_REFERENCE_INPUT)).resolves.toEqual({
      id: REPORT_ID,
      status: 'pending',
    });
    expect(tx.subscriptionPeriod.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: PERIOD_ID, subscription: { establishmentId: VENUE } },
      }),
    );
    expect(tx.subscriptionTransferReport.create).toHaveBeenCalledWith({
      data: { periodId: PERIOD_ID, bankReference: BANK_REFERENCE, amountMinor: BASIC_MONTHLY_MINOR, currency: CURRENCY },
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
        to: MASTERS[0].email,
        subject: 'Transferencia pendiente de revisión',
        html: expect.stringContaining('<p>'),
      }),
      expect.objectContaining({ notConfigured: 'SMTP_DISABLED', failed: 'MAIL_FAILED' }),
    );
  });

  it('reutiliza el reporte pendiente con la misma referencia y rechaza el resto', async () => {
    const same = build({
      previous: { id: 'report-prior', status: 'pending', bankReference: BANK_REFERENCE },
    });
    await expect(same.service.report(VENUE, ACTOR_ID, PERIOD_ID, BANK_REFERENCE_INPUT)).resolves.toEqual({
      id: 'report-prior',
      status: 'pending',
    });
    expect(same.tx.subscriptionTransferReport.create).not.toHaveBeenCalled();
    expect(same.deliverStrict).not.toHaveBeenCalled();

    for (const previous of [
      { id: 'report-prior', status: 'pending', bankReference: 'OTRA' },
      { id: 'report-prior', status: 'approved', bankReference: BANK_REFERENCE },
    ]) {
      const duplicate = build({ previous });
      await expect(
        duplicate.service.report(VENUE, ACTOR_ID, PERIOD_ID, BANK_REFERENCE),
      ).rejects.toMatchObject({ status: 409, code: 'TRANSFER_REVIEW_CONFLICT' });
    }
  });

  it('rechaza un período inexistente o que no es pagable', async () => {
    const missing = build({ period: null });
    await expect(missing.service.report(VENUE, ACTOR_ID, PERIOD_ID, BANK_REFERENCE)).rejects.toMatchObject(
      { status: 404, code: 'PERIOD_NOT_FOUND' },
    );

    const invalid = [
      lockedPeriod({ status: SubscriptionPeriodStatus.paid }),
      lockedPeriod({ amountMinor: 0n }),
      lockedPeriod({ currency: FOREIGN_CURRENCY }),
      lockedPeriod({
        subscription: { status: SubscriptionStatus.expired, currentPeriodEnd: PERIOD_START },
      }),
      lockedPeriod({
        subscription: {
          status: SubscriptionStatus.active,
          currentPeriodEnd: NEXT_CYCLE_START,
        },
      }),
    ];
    for (const period of invalid) {
      const { service } = build({ period });
      await expect(service.report(VENUE, ACTOR_ID, PERIOD_ID, BANK_REFERENCE)).rejects.toMatchObject({
        status: 409,
        code: 'TRANSFER_REVIEW_CONFLICT',
      });
    }
  });

  it('sin correo configurado o sin Maestros registra la alerta y no falla', async () => {
    const noMail = build();
    await expect(noMail.service.report(VENUE, ACTOR_ID, PERIOD_ID, BANK_REFERENCE)).resolves.toMatchObject({
      status: 'pending',
    });
    expect(noMail.logger.raw.warn).toHaveBeenCalledWith(
      { reportId: REPORT_ID },
      'transfer_alert_unavailable',
    );

    const noUsers = build({ mailConfigured: true, masters: [] });
    await noUsers.service.report(VENUE, ACTOR_ID, PERIOD_ID, BANK_REFERENCE);
    expect(noUsers.logger.raw.warn).toHaveBeenCalledWith(
      { reportId: REPORT_ID },
      'transfer_alert_unavailable',
    );

    const uncertain = build({
      mailConfigured: true,
      masters: MASTERS,
      deliverError: new Error('smtp down'),
    });
    await uncertain.service.report(VENUE, ACTOR_ID, PERIOD_ID, BANK_REFERENCE);
    expect(uncertain.logger.raw.warn).toHaveBeenCalledWith(
      { reportId: REPORT_ID },
      'transfer_alert_uncertain',
    );

    const broken = build({ mailConfigured: true, usersError: new Error('db down') });
    await expect(broken.service.report(VENUE, ACTOR_ID, PERIOD_ID, BANK_REFERENCE)).resolves.toMatchObject({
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
      pendingReports: [pendingTransferReport()],
    });

    await expect(service.pending(ACTOR_ID)).resolves.toEqual([
      expect.objectContaining({
        id: REPORT_ID,
        amountMinor: '49900',
        venue: VENUE_NAME,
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
      build({ report: transferReportRow({ status: 'approved' }) }).service.decide(
        ACTOR_ID,
        REPORT_ID,
        true,
        NOW,
      ),
    ).resolves.toEqual({ status: 'approved' });

    await expect(
      build({ report: transferReportRow({ status: 'rejected' }) }).service.decide(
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
    const amount = build({ report: transferReportRow({ amountMinor: 1n }) });
    await expect(amount.service.decide(ACTOR_ID, REPORT_ID, true, NOW)).rejects.toMatchObject({
      status: 409,
      code: 'TRANSFER_REVIEW_CONFLICT',
    });

    const currency = build({ report: transferReportRow({ currency: FOREIGN_CURRENCY }) });
    await expect(currency.service.decide(ACTOR_ID, REPORT_ID, true, NOW)).rejects.toMatchObject({
      status: 409,
      code: 'TRANSFER_REVIEW_CONFLICT',
    });
  });

  it('un rechazo cierra el reporte con su evento y sin tocar el contrato', async () => {
    const { service, tx } = build({ report: transferReportRow({ status: 'pending' }) });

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
        amountMinor: BASIC_MONTHLY_MINOR,
        currency: CURRENCY,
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
        amountMinor: BASIC_MONTHLY_MINOR,
        currency: CURRENCY,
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
    const duplicate = new Prisma.PrismaClientKnownRequestError(
      `${BANK_REFERENCE} repetida`,
      { code: 'P2002', clientVersion: '6.19.3' },
    );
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
