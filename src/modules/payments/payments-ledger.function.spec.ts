import { BookingStatus, PaymentMethod } from '@prisma/client';
import {
  collectedTotalsByMethodFromSql,
  movementRowsFromLedgerSql,
  paymentGroupsFromLedgerSql,
  type PaymentLedgerMovementJson,
} from './payments-ledger.function';

describe('payments-ledger.function', () => {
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
      space_name: 'Cancha 1',
      player_id: 'u1',
      player_display_name: 'Ana',
      starts_at: '2026-11-10T15:00:00.000Z',
      ends_at: '2026-11-10T16:00:00.000Z',
      status: BookingStatus.confirmed,
      payment_method: PaymentMethod.transfer,
      total_minor: '25000',
      currency: 'COP',
      updated_at: '2026-11-08T12:00:00.000Z',
    };

    const [row] = movementRowsFromLedgerSql([movement]);

    expect(row).toMatchObject({
      id: 'b1',
      publicCode: 'BK1',
      paymentMethod: PaymentMethod.transfer,
      totalMinor: 25_000n,
      space: { id: 's1', name: 'Cancha 1' },
      player: { id: 'u1', profile: { displayName: 'Ana' } },
    });
    expect(row.startsAt.toISOString()).toBe('2026-11-10T15:00:00.000Z');
  });
});