import { generateSlots } from '@/modules/spaces/slot-generator';
import { AppError } from '@/common/errors/app-error';
import {
  assertBookableTotal,
  BOOKING_TOTAL_MAX_MINOR,
  findAlternativeSlots,
  findRequestedRange,
  rangesOverlap,
  slotOverlapsBookings,
} from '@/modules/bookings/booking-slot';
import { CURRENCY, TIMEZONE } from './mocks/booking-fixtures';


const DATE = '2026-06-15'; // Monday

function generatedSlots() {
  return generateSlots({
    space: { id: 'space-1', slotMinutes: 60, bufferMinutes: 0 },
    timezone: TIMEZONE,
    date: DATE,
    currency: CURRENCY,
    operatingHours: [
      { dayOfWeek: 1, opensAtMinutes: 9 * 60, closesAtMinutes: 14 * 60 },
    ],
    exception: null,
    priceRules: [
      {
        id: 'peak',
        dayOfWeek: 1,
        startsAtMinutes: 10 * 60,
        endsAtMinutes: 11 * 60,
        amountMinor: 18_000n,
        currency: CURRENCY,
        priority: 10,
      },
    ],
  });
}

describe('booking slot validation', () => {
  it('accepts a single generated slot and takes its server-side price', () => {
    const range = findRequestedRange(
      generatedSlots(),
      '2026-06-15T15:00:00.000Z', // 10:00 Bogota
      '2026-06-15T16:00:00.000Z',
    );

    expect(range).toEqual({
      slots: [
        {
          startsAt: '2026-06-15T15:00:00.000Z',
          endsAt: '2026-06-15T16:00:00.000Z',
          priceMinor: '18000',
          currency: CURRENCY,
          available: true,
        },
      ],
      startsAt: '2026-06-15T15:00:00.000Z',
      endsAt: '2026-06-15T16:00:00.000Z',
      priceMinor: '18000',
      currency: CURRENCY,
      durationMinutes: 60,
    });
  });

  it('accepts a range spanning consecutive slots and keeps the exact duration', () => {
    const range = findRequestedRange(
      generatedSlots(),
      '2026-06-15T15:00:00.000Z', // 10:00 Bogota
      '2026-06-15T17:00:00.000Z', // 12:00 Bogota
    );

    expect(range?.slots.map((slot) => slot.startsAt)).toEqual([
      '2026-06-15T15:00:00.000Z',
      '2026-06-15T16:00:00.000Z',
    ]);
    // 18.000 de la franja pico + 0 de la franja sin regla (basePriceMinor null).
    expect(range?.priceMinor).toBe('18000');
    expect(range?.durationMinutes).toBe(120);
    expect(range?.startsAt).toBe('2026-06-15T15:00:00.000Z');
    expect(range?.endsAt).toBe('2026-06-15T17:00:00.000Z');
  });

  it('rejects a start outside the generated grid', () => {
    expect(
      findRequestedRange(
        generatedSlots(),
        '2026-06-15T15:30:00.000Z',
        '2026-06-15T16:30:00.000Z',
      ),
    ).toBeNull();
  });

  it('rejects an end that does not land on a generated slot end', () => {
    expect(
      findRequestedRange(
        generatedSlots(),
        '2026-06-15T15:00:00.000Z',
        '2026-06-15T16:30:00.000Z',
      ),
    ).toBeNull();
  });

  it('rejects an end that is not after the start', () => {
    expect(
      findRequestedRange(
        generatedSlots(),
        '2026-06-15T16:00:00.000Z',
        '2026-06-15T16:00:00.000Z',
      ),
    ).toBeNull();
    expect(
      findRequestedRange(
        generatedSlots(),
        '2026-06-15T17:00:00.000Z',
        '2026-06-15T15:00:00.000Z',
      ),
    ).toBeNull();
  });

  it('rejects a range that jumps over a closed gap between slots', () => {
    const slots = generateSlots({
      space: { id: 'space-1', slotMinutes: 60, bufferMinutes: 0 },
      timezone: TIMEZONE,
      date: DATE,
      currency: CURRENCY,
      operatingHours: [
        { dayOfWeek: 1, opensAtMinutes: 9 * 60, closesAtMinutes: 10 * 60 },
        { dayOfWeek: 1, opensAtMinutes: 12 * 60, closesAtMinutes: 14 * 60 },
      ],
      exception: null,
      priceRules: [],
    });

    expect(
      findRequestedRange(
        slots,
        '2026-06-15T14:00:00.000Z', // 09:00 Bogota
        '2026-06-15T18:00:00.000Z', // 13:00 Bogota
      ),
    ).toBeNull();
  });

  it('walks consecutive slots across the space buffer', () => {
    const slots = generateSlots({
      space: { id: 'space-1', slotMinutes: 60, bufferMinutes: 10 },
      timezone: TIMEZONE,
      date: DATE,
      currency: CURRENCY,
      operatingHours: [
        { dayOfWeek: 1, opensAtMinutes: 9 * 60, closesAtMinutes: 12 * 60 },
      ],
      exception: null,
      priceRules: [],
    });

    const range = findRequestedRange(
      slots,
      '2026-06-15T14:00:00.000Z', // 09:00 Bogota
      '2026-06-15T16:10:00.000Z', // 11:10 Bogota
      10,
    );

    expect(range?.slots).toHaveLength(2);
    expect(range?.durationMinutes).toBe(130);

    // Sin el buffer de la cancha la segunda franja no es contigua.
    expect(
      findRequestedRange(
        slots,
        '2026-06-15T14:00:00.000Z',
        '2026-06-15T16:10:00.000Z',
        0,
      ),
    ).toBeNull();
  });

  it('uses half-open ranges: adjacent slots do not overlap', () => {
    expect(
      rangesOverlap(
        '2026-06-15T15:00:00.000Z',
        '2026-06-15T16:00:00.000Z',
        '2026-06-15T16:00:00.000Z',
        '2026-06-15T17:00:00.000Z',
      ),
    ).toBe(false);

    expect(
      rangesOverlap(
        '2026-06-15T15:00:00.000Z',
        '2026-06-15T16:00:00.000Z',
        '2026-06-15T15:30:00.000Z',
        '2026-06-15T16:30:00.000Z',
      ),
    ).toBe(true);
  });

  it('excludes booked alternatives and returns at most three nearest slots', () => {
    const slots = generatedSlots();
    const occupied = [
      {
        startsAt: new Date('2026-06-15T16:00:00.000Z'),
        endsAt: new Date('2026-06-15T17:00:00.000Z'),
      },
    ];

    const alternatives = findAlternativeSlots(
      slots,
      occupied,
      {
        startsAt: '2026-06-15T15:00:00.000Z',
        endsAt: '2026-06-15T16:00:00.000Z',
      },
    );

    expect(alternatives).toHaveLength(3);
    expect(alternatives.map((slot) => slot.startsAt)).toEqual([
      '2026-06-15T14:00:00.000Z',
      '2026-06-15T17:00:00.000Z',
      '2026-06-15T18:00:00.000Z',
    ]);
    expect(alternatives.every((slot) => slot.priceMinor === '0')).toBe(true);
  });

  it('never suggests a slot inside the requested multi-slot range', () => {
    const alternatives = findAlternativeSlots(
      generatedSlots(),
      [],
      {
        startsAt: '2026-06-15T15:00:00.000Z',
        endsAt: '2026-06-15T17:00:00.000Z',
      },
    );

    expect(alternatives.map((slot) => slot.startsAt)).toEqual([
      '2026-06-15T14:00:00.000Z',
      '2026-06-15T17:00:00.000Z',
      '2026-06-15T18:00:00.000Z',
    ]);
  });

  it('detects a slot overlapping a booked range', () => {
    expect(
      slotOverlapsBookings(
        {
          startsAt: '2026-06-15T15:00:00.000Z',
          endsAt: '2026-06-15T16:00:00.000Z',
        },
        [
          {
            startsAt: new Date('2026-06-15T15:30:00.000Z'),
            endsAt: new Date('2026-06-15T16:30:00.000Z'),
          },
        ],
      ),
    ).toBe(true);
  });

  it('acepta el total exacto del máximo BIGINT y rechaza uno mayor', () => {
    expect(() => assertBookableTotal('0')).not.toThrow();
    expect(() =>
      assertBookableTotal(BOOKING_TOTAL_MAX_MINOR.toString()),
    ).not.toThrow();

    // El desbordamiento es una validación de la petición, no un 500 de SQL.
    try {
      assertBookableTotal((BOOKING_TOTAL_MAX_MINOR + 1n).toString());
      throw new Error('se esperaba VALIDATION_ERROR');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).getStatus()).toBe(400);
      expect((error as AppError).code).toBe('VALIDATION_ERROR');
    }
  });
});
