import { BookingStatus, PaymentMethod } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  collectedTotalsByMethodFromSql,
  movementRowsFromLedgerSql,
  paymentGroupsFromLedgerSql,
  queryEstablishmentPaymentMovements,
  type PaymentLedgerMovementJson,
} from '@/modules/payments/payments-ledger.function';
import { COURT_NAME, CURRENCY, CURSOR_BOOKING_ID, PLAYER_DISPLAY_NAME } from './mocks/payment-fixtures';


describe('payments-ledger.function', () => {
  it('rellena los tres métodos cuando el SQL trae todos', () => {
    const totals = collectedTotalsByMethodFromSql({
      cash: { count: 1, total_minor: '100' },
      transfer: { count: 2, total_minor: '200' },
      card: { count: 3, total_minor: '300' },
    });

    expect(totals.card.totalMinor).toBe('300');
    expect(totals.transfer.count).toBe(2);
  });

  it('normaliza totales cobrados con ceros para métodos ausentes', () => {
    const totals = collectedTotalsByMethodFromSql({
      cash: { count: 2, total_minor: '50000' },
    });

    expect(totals).toEqual({
      cash: { count: 2, totalMinor: '50000' },
      transfer: { count: 0, totalMinor: '0' },
      card: { count: 0, totalMinor: '0' },
    });
  });

  it('mapea agrupaciones SQL a PaymentGroup con bigint', () => {
    const groups = paymentGroupsFromLedgerSql([
      {
        status: BookingStatus.confirmed,
        payment_method: PaymentMethod.cash,
        count: 2,
        total_minor: '50000',
      },
    ]);

    expect(groups).toEqual([
      {
        status: BookingStatus.confirmed,
        paymentMethod: PaymentMethod.cash,
        count: 2,
        totalMinor: 50_000n,
      },
    ]);
  });

  it('mapea movimientos SQL al shape del ledger', () => {
    const movement: PaymentLedgerMovementJson = {
      booking_id: 'b1',
      public_code: 'BK1',
      space_id: 's1',
      space_name: COURT_NAME,
      player_id: 'u1',
      player_display_name: PLAYER_DISPLAY_NAME,
      starts_at: '2026-11-10T15:00:00.000Z',
      ends_at: '2026-11-10T16:00:00.000Z',
      status: BookingStatus.confirmed,
      payment_method: PaymentMethod.transfer,
      total_minor: '25000',
      discount_minor: '0',
      currency: CURRENCY,
      updated_at: '2026-11-08T12:00:00.000Z',
    };

    const [row] = movementRowsFromLedgerSql([movement]);

    expect(row).toMatchObject({
      id: 'b1',
      publicCode: 'BK1',
      paymentMethod: PaymentMethod.transfer,
      totalMinor: 25_000n,
      discountMinor: 0n,
      space: { id: 's1', name: COURT_NAME },
      player: { id: 'u1', profile: { displayName: PLAYER_DISPLAY_NAME } },
    });
    expect(row.startsAt.toISOString()).toBe('2026-11-10T15:00:00.000Z');
  });

  it('acepta displayName nulo en el jugador', () => {
    const movement: PaymentLedgerMovementJson = {
      booking_id: 'b2',
      public_code: 'BK2',
      space_id: 's1',
      space_name: 'Cancha',
      player_id: 'u2',
      player_display_name: null,
      starts_at: '2026-11-10T15:00:00.000Z',
      ends_at: '2026-11-10T16:00:00.000Z',
      status: BookingStatus.confirmed,
      payment_method: PaymentMethod.cash,
      total_minor: '1000',
      discount_minor: '0',
      currency: CURRENCY,
      updated_at: '2026-11-08T12:00:00.000Z',
    };

    const [row] = movementRowsFromLedgerSql([movement]);
    expect(row.player.profile?.displayName).toBeNull();
  });

  it('mapea un descuento persistido junto al importe final', () => {
    const movement: PaymentLedgerMovementJson = {
      booking_id: 'b3',
      public_code: 'BK3',
      space_id: 's1',
      space_name: COURT_NAME,
      player_id: 'u1',
      player_display_name: PLAYER_DISPLAY_NAME,
      starts_at: '2026-11-10T15:00:00.000Z',
      ends_at: '2026-11-10T16:00:00.000Z',
      status: BookingStatus.confirmed,
      payment_method: PaymentMethod.cash,
      total_minor: '27000',
      discount_minor: '3000',
      currency: CURRENCY,
      updated_at: '2026-11-08T12:00:00.000Z',
    };

    const [row] = movementRowsFromLedgerSql([movement]);

    expect(row.totalMinor).toBe(27_000n);
    expect(row.discountMinor).toBe(3_000n);
  });
});

describe('queryEstablishmentPaymentMovements', () => {
  function prismaMock(rows: unknown[]) {
    return {
      $queryRaw: jest.fn().mockResolvedValue(rows),
    } as unknown as PrismaService;
  }

  it('devuelve vacío si la función SQL no devuelve filas', async () => {
    const prisma = prismaMock([]);
    await expect(
      queryEstablishmentPaymentMovements(prisma, {
        establishmentId: 'e1',
        includeMovements: false,
      }),
    ).resolves.toEqual({
      groups: [],
      totals_by_payment_method: {},
      movements: [],
    });
  });

  it('normaliza campos ausentes en el JSON de la función', async () => {
    const prisma = prismaMock([{ result: {} }]);
    await expect(
      queryEstablishmentPaymentMovements(prisma, {
        establishmentId: 'e1',
        includeMovements: true,
      }),
    ).resolves.toEqual({
      groups: [],
      totals_by_payment_method: {},
      movements: [],
    });
  });

  it('propaga el payload completo y acepta todos los filtros', async () => {
    const payload = {
      groups: [
        {
          status: BookingStatus.confirmed,
          payment_method: PaymentMethod.cash,
          count: 1,
          total_minor: '10',
        },
      ],
      totals_by_payment_method: {
        cash: { count: 1, total_minor: '10' },
      },
      movements: [],
    };
    const prisma = prismaMock([{ result: payload }]);

    await expect(
      queryEstablishmentPaymentMovements(prisma, {
        establishmentId: 'e1',
        paymentMethod: PaymentMethod.card,
        fromInstant: new Date('2026-11-01T05:00:00.000Z'),
        toInstant: new Date('2026-11-29T05:00:00.000Z'),
        status: BookingStatus.cancelled,
        spaceId: CURSOR_BOOKING_ID,
        includeMovements: false,
      }),
    ).resolves.toEqual(payload);

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });
});