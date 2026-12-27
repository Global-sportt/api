import { BookingStatus, PaymentMethod } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import * as ledger from '@/modules/payments/payments-ledger.function';
import {
  encodePaymentMovementCursor,
} from '@/modules/payments/payments-movement-cursor';
import {
  PaymentsService,
  resolvePaymentsPeriod,
  summarizePaymentGroups,
} from '@/modules/payments/payments.service';
import type { PaymentGroup } from '@/modules/payments/payments.types';
import { COURT_NAME, CURRENCY, FIRST_BOOKING_ID, PLAYER_DISPLAY_NAME, SECOND_BOOKING_ID, TIMEZONE } from './mocks/payment-fixtures';


/** 2026-11-28T15:00Z is 10:00 in Bogotá, so the local day is 2026-11-28. */
const NOW = new Date('2026-11-28T15:00:00.000Z');

interface PrismaMock {
  establishment: { findUnique: jest.Mock };
  $queryRaw: jest.Mock;
}

function sqlLedgerPayload(
  groups: Array<{
    status: BookingStatus;
    paymentMethod: PaymentMethod;
    count: number;
    totalMinor: bigint;
  }>,
  movements: ReturnType<typeof sqlMovement>[] = [],
) {
  return {
    groups: groups.map((group) => ({
      status: group.status,
      payment_method: group.paymentMethod,
      count: group.count,
      total_minor: group.totalMinor.toString(),
    })),
    totals_by_payment_method: {},
    movements,
  };
}

function sqlMovement(overrides: Record<string, unknown> = {}) {
  const base = {
    booking_id: 'booking-1',
    public_code: 'BK1',
    space_id: 'space-1',
    space_name: COURT_NAME,
    player_id: 'user-1',
    player_display_name: PLAYER_DISPLAY_NAME,
    starts_at: '2026-11-10T15:00:00.000Z',
    ends_at: '2026-11-10T16:00:00.000Z',
    status: BookingStatus.confirmed,
    payment_method: PaymentMethod.cash,
    total_minor: '25000',
    discount_minor: '0',
    currency: CURRENCY,
    updated_at: '2026-11-08T12:00:00.000Z',
  };
  return { ...base, ...overrides };
}

async function expectAppError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  try {
    await promise;
    throw new Error(`Se esperaba un AppError ${status} ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.getStatus()).toBe(status);
    expect(appError.code).toBe(code);
  }
}

function flatGroup(
  status: BookingStatus,
  paymentMethod: PaymentMethod,
  count: number,
  totalMinor: bigint,
): PaymentGroup {
  return { status, paymentMethod, count, totalMinor };
}

describe('PaymentsService', () => {
  let prisma: PrismaMock;
  let service: PaymentsService;

  beforeEach(() => {
    prisma = {
      establishment: { findUnique: jest.fn() },
      $queryRaw: jest.fn(),
    };
    prisma.establishment.findUnique.mockResolvedValue({
      timezone: TIMEZONE,
      currency: CURRENCY,
    });
    prisma.$queryRaw.mockResolvedValue([
      { result: sqlLedgerPayload([]) },
    ]);

    service = new PaymentsService(prisma as unknown as PrismaService);
  });

  describe('periodo', () => {
    it('por defecto usa el mes calendario actual hasta hoy (día local)', () => {
      const period = resolvePaymentsPeriod(undefined, undefined, TIMEZONE, NOW);

      expect(period).toEqual({
        from: '2026-11-01',
        to: '2026-11-28',
        timezone: TIMEZONE,
        fromInstant: new Date('2026-11-01T05:00:00.000Z'),
        toInstant: new Date('2026-11-29T05:00:00.000Z'),
      });
    });

    it('trata from y to como días locales inclusivos', () => {
      const period = resolvePaymentsPeriod(
        '2026-06-15',
        '2026-06-15',
        TIMEZONE,
        NOW,
      );

      expect(period.fromInstant).toEqual(
        new Date('2026-06-15T05:00:00.000Z'),
      );
      expect(period.toInstant).toEqual(new Date('2026-06-16T05:00:00.000Z'));
    });

    it('completa el extremo faltante con hoy o con el día 1 del mes de to', () => {
      expect(
        resolvePaymentsPeriod('2026-10-05', undefined, TIMEZONE, NOW),
      ).toMatchObject({ from: '2026-10-05', to: '2026-11-28' });

      expect(
        resolvePaymentsPeriod(undefined, '2026-10-15', TIMEZONE, NOW),
      ).toMatchObject({ from: '2026-10-01', to: '2026-10-15' });
    });

    it('rechaza fechas imposibles, from > to y rangos mayores a 366 días', async () => {
      expect(() =>
        resolvePaymentsPeriod('2026-02-30', '2026-03-01', TIMEZONE, NOW),
      ).toThrow(AppError);
      expect(() =>
        resolvePaymentsPeriod('2026-01-01', '2026-13-01', TIMEZONE, NOW),
      ).toThrow(AppError);

      await expectAppError(
        service.list('e1', { from: '2026-11-29', to: '2026-11-28' }, NOW),
        400,
        'VALIDATION_ERROR',
      );

      await expectAppError(
        service.list('e1', { from: '2025-01-01', to: '2026-01-02' }, NOW),
        400,
        'VALIDATION_ERROR',
      );
    });
  });

  describe('listado', () => {
    let querySpy: jest.SpiedFunction<
      typeof ledger.queryEstablishmentPaymentMovements
    >;

    beforeEach(() => {
      querySpy = jest.spyOn(ledger, 'queryEstablishmentPaymentMovements');
    });

    afterEach(() => {
      querySpy.mockRestore();
    });

    it('invoca la función SQL con la sede y el rango de startsAt', async () => {
      querySpy.mockResolvedValue({
        groups: [],
        totals_by_payment_method: {},
        movements: [],
      });

      await service.list(
        'establishment-1',
        { from: '2026-11-01', to: '2026-11-28' },
        NOW,
      );

      expect(querySpy).toHaveBeenCalledWith(prisma, {
        establishmentId: 'establishment-1',
        paymentMethod: undefined,
        fromInstant: new Date('2026-11-01T05:00:00.000Z'),
        toInstant: new Date('2026-11-29T05:00:00.000Z'),
        status: undefined,
        spaceId: undefined,
        includeMovements: true,
        includeGroups: false,
        includeCollectedTotals: true,
        movementsLimit: 51,
      });
    });

    it('pasa método de pago, estado y espacio a la función SQL', async () => {
      querySpy.mockResolvedValue({
        groups: [],
        totals_by_payment_method: {},
        movements: [],
      });

      await service.list(
        'establishment-1',
        {
          from: '2026-11-01',
          to: '2026-11-28',
          status: BookingStatus.cancelled,
          paymentMethod: PaymentMethod.transfer,
          spaceId: 'space-9',
        },
        NOW,
      );

      expect(querySpy).toHaveBeenCalledWith(prisma, {
        establishmentId: 'establishment-1',
        paymentMethod: PaymentMethod.transfer,
        fromInstant: new Date('2026-11-01T05:00:00.000Z'),
        toInstant: new Date('2026-11-29T05:00:00.000Z'),
        status: BookingStatus.cancelled,
        spaceId: 'space-9',
        includeMovements: true,
        includeGroups: false,
        includeCollectedTotals: true,
        movementsLimit: 51,
      });
    });

    it('mapea la fila y deriva cancelledAt de updatedAt solo en canceladas', async () => {
      querySpy.mockResolvedValue({
        groups: [],
        totals_by_payment_method: {},
        movements: [
          sqlMovement({
            booking_id: 'booking-cancelled',
            public_code: 'BK-CANCELLED',
            status: BookingStatus.cancelled,
            payment_method: PaymentMethod.card,
            total_minor: '30000',
            discount_minor: '5000',
            updated_at: '2026-11-09T18:30:00.000Z',
          }),
          sqlMovement({
            booking_id: 'booking-confirmed',
            public_code: 'BK-CONFIRMED',
            player_id: 'user-2',
            player_display_name: null,
          }),
        ],
      });

      const page = await service.list(
        'establishment-1',
        { from: '2026-11-01', to: '2026-11-28' },
        NOW,
      );

      expect(page.hasMore).toBe(false);
      expect(page.nextCursor).toBeNull();
      expect(page.items).toEqual([
        {
          bookingId: 'booking-cancelled',
          publicCode: 'BK-CANCELLED',
          espacio: { id: 'space-1', name: COURT_NAME },
          jugador: { id: 'user-1', displayName: PLAYER_DISPLAY_NAME },
          startsAt: '2026-11-10T15:00:00.000Z',
          endsAt: '2026-11-10T16:00:00.000Z',
          status: BookingStatus.cancelled,
          paymentMethod: PaymentMethod.card,
          totalMinor: '30000',
          discountMinor: '5000',
          currency: CURRENCY,
          cancelledAt: '2026-11-09T18:30:00.000Z',
        },
        {
          bookingId: 'booking-confirmed',
          publicCode: 'BK-CONFIRMED',
          espacio: { id: 'space-1', name: COURT_NAME },
          jugador: { id: 'user-2', displayName: null },
          startsAt: '2026-11-10T15:00:00.000Z',
          endsAt: '2026-11-10T16:00:00.000Z',
          status: BookingStatus.confirmed,
          paymentMethod: PaymentMethod.cash,
          totalMinor: '25000',
          discountMinor: '0',
          currency: CURRENCY,
          cancelledAt: null,
        },
      ]);
    });

    it('pagina con límite y pasa el cursor decodificado al ledger', async () => {
      querySpy.mockResolvedValue({
        groups: [],
        totals_by_payment_method: {},
        movements: [
          sqlMovement({
            booking_id: FIRST_BOOKING_ID,
          }),
          sqlMovement({
            booking_id: SECOND_BOOKING_ID,
          }),
        ],
      });

      const page = await service.list(
        'establishment-1',
        { from: '2026-11-01', to: '2026-11-28', limit: 1 },
        NOW,
      );

      expect(page.items).toHaveLength(1);
      expect(page.hasMore).toBe(true);
      expect(page.nextCursor).toEqual(expect.any(String));

      querySpy.mockResolvedValue({
        groups: [],
        totals_by_payment_method: {},
        movements: [],
      });

      const cursor = encodePaymentMovementCursor({
        startsAt: '2026-11-10T15:00:00.000Z',
        bookingId: FIRST_BOOKING_ID,
      });

      await service.list(
        'establishment-1',
        {
          from: '2026-11-01',
          to: '2026-11-28',
          cursor,
        },
        NOW,
      );

      expect(querySpy).toHaveBeenLastCalledWith(
        prisma,
        expect.objectContaining({
          cursorStartsAt: new Date('2026-11-10T15:00:00.000Z'),
          cursorBookingId: FIRST_BOOKING_ID,
          movementsLimit: 51,
        }),
      );
    });
  });

  describe('recaudo', () => {
    it('tolera una respuesta SQL vacía', async () => {
      prisma.$queryRaw.mockResolvedValue([]);

      const response = await service.recaudo(
        'establishment-1',
        { from: '2026-11-01', to: '2026-11-28' },
        NOW,
      );

      expect(response.movements).toEqual([]);
      expect(response.hasMore).toBe(false);
      expect(response.nextCursor).toBeNull();
      expect(response.cancelledInRange).toEqual({ count: 0, totalMinor: '0' });
      expect(response.totalsByPaymentMethod.card).toEqual({
        count: 0,
        totalMinor: '0',
      });
    });

    it('devuelve movimientos y totales cobrados por método en el rango', async () => {
      prisma.$queryRaw.mockResolvedValue([
        {
          result: {
            ...sqlLedgerPayload([
              flatGroup(BookingStatus.confirmed, PaymentMethod.cash, 2, 50_000n),
              flatGroup(BookingStatus.confirmed, PaymentMethod.transfer, 1, 25_000n),
            ]),
            totals_by_payment_method: {
              cash: { count: 2, total_minor: '50000' },
              transfer: { count: 1, total_minor: '25000' },
            },
            movements: [sqlMovement()],
          },
        },
      ]);

      const response = await service.recaudo(
        'establishment-1',
        { from: '2026-11-01', to: '2026-11-28' },
        NOW,
      );

      expect(response).toMatchObject({
        from: '2026-11-01',
        to: '2026-11-28',
        timezone: TIMEZONE,
        currency: CURRENCY,
        totalsByPaymentMethod: {
          cash: { count: 2, totalMinor: '50000' },
          transfer: { count: 1, totalMinor: '25000' },
          card: { count: 0, totalMinor: '0' },
        },
        movements: [
          expect.objectContaining({
            bookingId: 'booking-1',
            paymentMethod: PaymentMethod.cash,
            totalMinor: '25000',
          }),
        ],
        hasMore: false,
        nextCursor: null,
        cancelledInRange: { count: 0, totalMinor: '0' },
      });
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('incluye summary cuando includeSummary es true', async () => {
      const spy = jest.spyOn(ledger, 'queryEstablishmentPaymentMovements');
      spy.mockResolvedValue({
        groups: [
          {
            status: BookingStatus.confirmed,
            payment_method: PaymentMethod.cash,
            count: 1,
            total_minor: '25000',
          },
        ],
        totals_by_payment_method: {},
        movements: [],
        cancelled_in_range: { count: 0, total_minor: '0' },
      });

      const response = await service.recaudo(
        'establishment-1',
        { from: '2026-11-01', to: '2026-11-28', includeSummary: true },
        NOW,
      );

      expect(response.summary).toMatchObject({
        from: '2026-11-01',
        to: '2026-11-28',
        totalBookings: 1,
        collected: {
          total: { count: 1, totalMinor: '25000' },
        },
      });
      expect(spy).toHaveBeenCalledWith(
        prisma,
        expect.objectContaining({ includeGroups: true }),
      );
      spy.mockRestore();
    });
  });

  describe('resumen', () => {
    it('separa cobrado, canceladas, pending_payment y expired por método', async () => {
      prisma.$queryRaw.mockResolvedValue([
        {
          result: sqlLedgerPayload([
            flatGroup(BookingStatus.confirmed, PaymentMethod.cash, 2, 50_000n),
            flatGroup(BookingStatus.checked_in, PaymentMethod.transfer, 1, 25_000n),
            flatGroup(BookingStatus.completed, PaymentMethod.card, 1, 30_000n),
            flatGroup(BookingStatus.no_show, PaymentMethod.cash, 1, 25_000n),
            flatGroup(BookingStatus.cancelled, PaymentMethod.cash, 1, 25_000n),
            flatGroup(BookingStatus.cancelled, PaymentMethod.transfer, 1, 15_000n),
            flatGroup(BookingStatus.pending_payment, PaymentMethod.card, 1, 20_000n),
            flatGroup(BookingStatus.expired, PaymentMethod.cash, 1, 10_000n),
          ]),
        },
      ]);

      const summary = await service.summary(
        'establishment-1',
        { from: '2026-11-01', to: '2026-11-28' },
        NOW,
      );

      expect(summary).toEqual({
        from: '2026-11-01',
        to: '2026-11-28',
        timezone: TIMEZONE,
        currency: CURRENCY,
        totalBookings: 9,
        collected: {
          byMethod: {
            cash: { count: 3, totalMinor: '75000' },
            transfer: { count: 1, totalMinor: '25000' },
            card: { count: 1, totalMinor: '30000' },
          },
          total: { count: 5, totalMinor: '130000' },
        },
        cancelled: {
          byMethod: {
            cash: { count: 1, totalMinor: '25000' },
            transfer: { count: 1, totalMinor: '15000' },
            card: { count: 0, totalMinor: '0' },
          },
          total: { count: 2, totalMinor: '40000' },
        },
        pendingPayment: { count: 1, totalMinor: '20000' },
        expired: { count: 1, totalMinor: '10000' },
      });

      // The methods of each bucket must always reconcile with its total.
      for (const bucket of [summary.collected, summary.cancelled]) {
        const count = Object.values(bucket.byMethod).reduce(
          (total, method) => total + method.count,
          0,
        );
        const totalMinor = Object.values(bucket.byMethod).reduce(
          (total, method) => total + BigInt(method.totalMinor),
          0n,
        );
        expect(bucket.total.count).toBe(count);
        expect(bucket.total.totalMinor).toBe(totalMinor.toString());
      }

      // Every booking falls in exactly one reported group.
      expect(summary.totalBookings).toBe(
        summary.collected.total.count +
          summary.cancelled.total.count +
          summary.pendingPayment.count +
          summary.expired.count,
      );
    });

    it('devuelve ceros y los tres métodos cuando no hay reservas', async () => {
      const summary = await service.summary(
        'establishment-1',
        { from: '2026-11-01', to: '2026-11-28' },
        NOW,
      );

      expect(summary).toMatchObject({
        totalBookings: 0,
        collected: {
          byMethod: {
            cash: { count: 0, totalMinor: '0' },
            transfer: { count: 0, totalMinor: '0' },
            card: { count: 0, totalMinor: '0' },
          },
          total: { count: 0, totalMinor: '0' },
        },
        cancelled: {
          byMethod: {
            cash: { count: 0, totalMinor: '0' },
            transfer: { count: 0, totalMinor: '0' },
            card: { count: 0, totalMinor: '0' },
          },
          total: { count: 0, totalMinor: '0' },
        },
        pendingPayment: { count: 0, totalMinor: '0' },
        expired: { count: 0, totalMinor: '0' },
      });
      expect(prisma.$queryRaw).toHaveBeenCalled();
    });

    it('falla si el ledger no devolvió summary con includeSummary', async () => {
      const recaudoSpy = jest.spyOn(service, 'recaudo').mockResolvedValue({
        from: '2026-11-01',
        to: '2026-11-28',
        timezone: TIMEZONE,
        currency: CURRENCY,
        totalsByPaymentMethod: {
          cash: { count: 0, totalMinor: '0' },
          transfer: { count: 0, totalMinor: '0' },
          card: { count: 0, totalMinor: '0' },
        },
        cancelledInRange: { count: 0, totalMinor: '0' },
        movements: [],
        nextCursor: null,
        hasMore: false,
      });

      await expectAppError(
        service.summary(
          'establishment-1',
          { from: '2026-11-01', to: '2026-11-28' },
          NOW,
        ),
        500,
        'INTERNAL_ERROR',
      );

      recaudoSpy.mockRestore();
    });
  });

  it('falla con 404 si la sede desapareció antes de consultar', async () => {
    prisma.establishment.findUnique.mockResolvedValue(null);

    await expectAppError(
      service.list('missing', {}, NOW),
      404,
      'ESTABLISHMENT_NOT_FOUND',
    );
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('summarizePaymentGroups', () => {
  it('acumula bigint y serializa todos los montos como string', () => {
    const summary = summarizePaymentGroups(
      [
        flatGroup(BookingStatus.confirmed, PaymentMethod.cash, 1, 9_007_199_254_740_993n),
        flatGroup(BookingStatus.cancelled, PaymentMethod.card, 1, 1n),
      ],
      { from: '2026-11-01', to: '2026-11-28', timezone: TIMEZONE },
      CURRENCY,
    );

    expect(summary.collected.byMethod.cash.totalMinor).toBe(
      '9007199254740993',
    );
    expect(summary.collected.total.totalMinor).toBe('9007199254740993');
    expect(summary.cancelled.byMethod.card.totalMinor).toBe('1');
    expect(summary.totalBookings).toBe(2);
  });
});
