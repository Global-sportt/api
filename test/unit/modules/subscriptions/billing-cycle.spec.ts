import {
  addPeriod,
  isDue,
  quoteRemainingCycle,
} from '@/modules/subscriptions/billing-cycle';

const at = (iso: string) => new Date(iso);

describe('addPeriod', () => {
  it('suma un mes conservando el día y la hora UTC', () => {
    expect(addPeriod(at('2026-01-15T14:30:00.000Z'), 'monthly').toISOString()).toBe(
      '2026-02-15T14:30:00.000Z',
    );
  });

  it('recorta al último día del mes destino', () => {
    expect(addPeriod(at('2026-01-31T00:00:00.000Z'), 'monthly').toISOString()).toBe(
      '2026-02-28T00:00:00.000Z',
    );
    expect(addPeriod(at('2028-01-31T00:00:00.000Z'), 'monthly').toISOString()).toBe(
      '2028-02-29T00:00:00.000Z',
    );
    expect(addPeriod(at('2026-08-31T00:00:00.000Z'), 'quarterly').toISOString()).toBe(
      '2026-11-30T00:00:00.000Z',
    );
  });

  it('cruza el año en trimestral y anual', () => {
    expect(addPeriod(at('2026-11-30T12:00:00.000Z'), 'quarterly').toISOString()).toBe(
      '2027-02-28T12:00:00.000Z',
    );
    expect(addPeriod(at('2028-02-29T08:00:00.000Z'), 'yearly').toISOString()).toBe(
      '2029-02-28T08:00:00.000Z',
    );
  });
});

describe('quoteRemainingCycle', () => {
  const periodStart = at('2026-12-01T00:00:00.000Z');
  const periodEnd = at('2027-01-01T00:00:00.000Z');

  it('cobra solo la diferencia prorrateada por el resto del ciclo', () => {
    const quote = quoteRemainingCycle({
      currentPriceMinor: 49_900n,
      targetPriceMinor: 99_900n,
      periodStart,
      periodEnd,
      now: at('2026-12-17T00:00:00.000Z'),
    });

    // Quedan 15 de 31 días: 99.900 y 49.900 se prorratean y restan.
    expect(quote.remainingDays).toBe(15);
    expect(quote.amountMinor).toBe(24_193n);
    expect(quote.remainingRatio).toBeCloseTo(15 / 31, 6);
  });

  it('redondea a la baja y nunca genera saldo a favor', () => {
    const cheaper = quoteRemainingCycle({
      currentPriceMinor: 99_900n,
      targetPriceMinor: 49_900n,
      periodStart,
      periodEnd,
      now: at('2026-12-17T00:00:00.000Z'),
    });
    expect(cheaper.amountMinor).toBe(0n);

    const atStart = quoteRemainingCycle({
      currentPriceMinor: 49_900n,
      targetPriceMinor: 99_900n,
      periodStart,
      periodEnd,
      now: periodStart,
    });
    expect(atStart.amountMinor).toBe(50_000n);
    expect(atStart.remainingDays).toBe(31);
  });

  it('devuelve cero cuando el ciclo ya terminó', () => {
    const quote = quoteRemainingCycle({
      currentPriceMinor: 49_900n,
      targetPriceMinor: 99_900n,
      periodStart,
      periodEnd,
      now: at('2027-02-01T00:00:00.000Z'),
    });

    expect(quote.amountMinor).toBe(0n);
    expect(quote.remainingDays).toBe(0);
  });

  it('rechaza períodos invertidos', () => {
    expect(() =>
      quoteRemainingCycle({
        currentPriceMinor: 1n,
        targetPriceMinor: 2n,
        periodStart: periodEnd,
        periodEnd: periodStart,
        now: periodStart,
      }),
    ).toThrow(RangeError);
  });
});

describe('isDue', () => {
  it('solo vence cuando la fecha de cobro ya pasó', () => {
    expect(isDue(at('2027-01-01T00:00:00.000Z'), at('2027-01-01T00:00:00.000Z'))).toBe(
      true,
    );
    expect(isDue(at('2027-01-01T00:00:00.000Z'), at('2026-12-31T23:59:59.000Z'))).toBe(
      false,
    );
    expect(isDue(null, at('2027-01-01T00:00:00.000Z'))).toBe(false);
  });
});
