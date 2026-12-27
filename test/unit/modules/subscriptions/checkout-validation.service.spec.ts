import { SubscriptionPeriodStatus, SubscriptionStatus } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import {
  CheckoutValidationService,
} from '@/modules/subscriptions/checkout-validation.service';
import { CHARGE_ID, CURRENCY, ESTABLISHMENT_ID, FOREIGN_CURRENCY } from './mocks/subscription-fixtures';


/**
 * Validación previa al checkout: solo el intento vigente del período que la
 * sede debe puede abrirse. Incluye la frontera de la recontratación en vuelo,
 * que descarta el período del contrato anterior.
 */

const PERIOD_START = new Date('2026-12-01T00:00:00.000Z');
const PERIOD_END = new Date('2027-01-01T00:00:00.000Z');
const CLAIMED_AT = new Date('2026-12-10T00:00:00.000Z');
const INVALID = { status: 409, code: 'CHECKOUT_NOT_CURRENT' };

interface Row {
  amountMinor: bigint;
  currency: string;
  attempt: number;
  subscription: {
    status: SubscriptionStatus;
    currentPeriodStart: Date | null;
    currentPeriodEnd: Date | null;
    planId: string;
    recontractClaimedAt: Date | null;
  };
  period: {
    status: SubscriptionPeriodStatus;
    paidAt: Date | null;
    startsAt: Date;
    amountMinor: bigint;
    currency: string;
    transferReports: Array<{ id: string }>;
    charges: Array<{ id: string }>;
    _count: { charges: number };
  };
  quote: {
    status: string;
    periodEnd: Date;
    periodStart: Date;
    fromPlanId: string;
    amountMinor: bigint;
    currency: string;
  } | null;
}

function baseRow(): Row {
  return {
    amountMinor: 49_900n,
    currency: CURRENCY,
    attempt: 1,
    subscription: {
      status: SubscriptionStatus.active,
      currentPeriodStart: PERIOD_START,
      currentPeriodEnd: PERIOD_END,
      planId: 'basic',
      recontractClaimedAt: null,
    },
    period: {
      status: SubscriptionPeriodStatus.pending,
      paidAt: null,
      startsAt: PERIOD_START,
      amountMinor: 49_900n,
      currency: CURRENCY,
      transferReports: [],
      charges: [{ id: CHARGE_ID }],
      _count: { charges: 1 },
    },
    quote: null,
  };
}

function build(row: Row | null) {
  const findFirst = jest.fn().mockResolvedValue(row);
  const prisma = {
    $transaction: jest.fn(async (callback: (tx: unknown) => unknown) =>
      callback({ subscriptionCharge: { findFirst } }),
    ),
  };
  return {
    service: new CheckoutValidationService(prisma as unknown as PrismaService),
    findFirst,
    prisma,
  };
}

describe('CheckoutValidationService — período del contrato', () => {
  it('acepta el intento vigente del primer contrato pendiente de pago', async () => {
    const row = baseRow();
    row.subscription.status = SubscriptionStatus.pending_payment;
    const { service, findFirst, prisma } = build(row);

    await expect(service.validate(ESTABLISHMENT_ID, CHARGE_ID)).resolves.toEqual({
      chargeId: CHARGE_ID,
      valid: true,
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: CHARGE_ID,
          status: 'pending',
          providerRef: null,
          providerTransactionId: null,
          subscription: { establishmentId: ESTABLISHMENT_ID, status: { not: 'expired' } },
        }),
        select: expect.objectContaining({
          subscription: {
            select: expect.objectContaining({ recontractClaimedAt: true }),
          },
        }),
      }),
    );
  });

  it('acepta la renovación cuando el fin del período es el inicio de la obligación', async () => {
    const row = baseRow();
    row.period.startsAt = PERIOD_END;
    row.subscription.currentPeriodEnd = PERIOD_END;
    const { service } = build(row);

    await expect(service.validate(ESTABLISHMENT_ID, CHARGE_ID)).resolves.toMatchObject({
      valid: true,
    });
  });

  it('rechaza el período del contrato anterior durante la recontratación', async () => {
    const row = baseRow();
    row.subscription.status = SubscriptionStatus.pending_payment;
    row.subscription.recontractClaimedAt = CLAIMED_AT;
    row.period.startsAt = PERIOD_START;
    const { service } = build(row);

    await expect(service.validate(ESTABLISHMENT_ID, CHARGE_ID)).rejects.toMatchObject(INVALID);
  });

  it('acepta el período del contrato nuevo reclamado en su fecha de inicio', async () => {
    const row = baseRow();
    row.subscription.status = SubscriptionStatus.pending_payment;
    row.subscription.recontractClaimedAt = CLAIMED_AT;
    row.period.startsAt = CLAIMED_AT;
    row.subscription.currentPeriodEnd = null;
    const { service } = build(row);

    await expect(service.validate(ESTABLISHMENT_ID, CHARGE_ID)).resolves.toMatchObject({
      valid: true,
    });
  });

  it('rechaza un período pagado, cerrado, con otro intento o con otro importe', async () => {
    const invalid: Array<(row: Row) => void> = [
      (row) => { row.period.status = SubscriptionPeriodStatus.paid; },
      (row) => { row.period.status = SubscriptionPeriodStatus.skipped; },
      (row) => { row.period.paidAt = PERIOD_START; },
      (row) => { row.period.charges = [{ id: 'otro' }]; },
      (row) => { row.period.charges = []; },
      (row) => { row.period._count.charges = 2; },
      (row) => { row.period.transferReports = [{ id: 'report-1' }]; },
      (row) => { row.period.amountMinor = 1n; },
      (row) => { row.period.currency = FOREIGN_CURRENCY; },
      (row) => { row.subscription.currentPeriodEnd = new Date('2027-02-01T00:00:00.000Z'); },
    ];

    // La renovación válida (el período empieza donde termina el ciclo vigente)
    // se acepta; así cada mutación rompe solo el control que prueba y no las
    // fechas, que ya rechazarían de entrada.
    const valid = baseRow();
    valid.period.startsAt = PERIOD_END;
    await expect(build(valid).service.validate(ESTABLISHMENT_ID, CHARGE_ID)).resolves.toMatchObject(
      { valid: true },
    );

    for (const mutate of invalid) {
      const row = baseRow();
      row.period.startsAt = PERIOD_END;
      mutate(row);
      const { service } = build(row);
      await expect(service.validate(ESTABLISHMENT_ID, CHARGE_ID)).rejects.toMatchObject(INVALID);
    }
  });

  it('rechaza cuando no existe el cobro o el período', async () => {
    await expect(build(null).service.validate(ESTABLISHMENT_ID, CHARGE_ID)).rejects.toMatchObject(
      INVALID,
    );
    const withoutPeriod = { ...baseRow(), period: undefined } as unknown as Row;
    await expect(
      build(withoutPeriod).service.validate(ESTABLISHMENT_ID, CHARGE_ID),
    ).rejects.toMatchObject(INVALID);
  });
});

describe('CheckoutValidationService — ascenso confirmado', () => {
  function upgradeRow(): Row {
    const row = baseRow();
    row.period.status = SubscriptionPeriodStatus.paid;
    const periodEnd = new Date(Date.now() + 86_400_000);
    row.quote = {
      status: 'confirmed',
      periodEnd,
      periodStart: PERIOD_START,
      fromPlanId: 'basic',
      amountMinor: 49_900n,
      currency: CURRENCY,
    };
    row.subscription.currentPeriodStart = PERIOD_START;
    row.subscription.currentPeriodEnd = periodEnd;
    return row;
  }

  it('acepta el ascenso confirmado sobre el ciclo vigente', async () => {
    const { service } = build(upgradeRow());

    await expect(service.validate(ESTABLISHMENT_ID, CHARGE_ID)).resolves.toMatchObject({
      valid: true,
    });
  });

  it('rechaza un ascenso vencido, de otro plan, de otro ciclo o con otro importe', async () => {
    const invalid: Array<(row: Row) => void> = [
      (row) => { row.quote!.status = 'expired'; },
      (row) => {
        row.quote!.periodEnd = new Date(Date.now() - 1000);
        row.subscription.currentPeriodEnd = row.quote!.periodEnd;
      },
      (row) => { row.subscription.status = SubscriptionStatus.paused; },
      (row) => { row.subscription.planId = 'premium'; },
      (row) => { row.subscription.currentPeriodStart = new Date('2026-11-01T00:00:00.000Z'); },
      (row) => { row.subscription.currentPeriodEnd = new Date('2027-02-01T00:00:00.000Z'); },
      (row) => { row.quote!.amountMinor = 1n; },
      (row) => { row.quote!.currency = FOREIGN_CURRENCY; },
    ];

    for (const mutate of invalid) {
      const row = upgradeRow();
      mutate(row);
      const { service } = build(row);
      await expect(service.validate(ESTABLISHMENT_ID, CHARGE_ID)).rejects.toMatchObject(INVALID);
    }
  });
});
