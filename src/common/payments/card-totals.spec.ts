import {
  computeCardTotals,
  roundingStepForCurrency,
  type CardFeeRates,
} from './card-totals';

const CONTRACT_RATES: CardFeeRates = {
  platformFeeRate: 0.0265,
  gatewayFeeRate: 0.0264,
  gatewayFixedFeeMinor: 69_000n, // 690 COP
  ivaRate: 0.19,
};

/** COP is charged in whole pesos. */
const COP_STEP = { roundingStepMinor: 100n };

describe('computeCardTotals', () => {
  it('resuelve el ejemplo del contrato: 100.000 -> total 106.827', () => {
    const totals = computeCardTotals(10_000_000n, CONTRACT_RATES, COP_STEP);

    expect(totals.totalMinor).toBe(10_682_700n);
    expect(totals.platformFeeMinor).toBe(265_000n);
    expect(totals.bookingAmountMinor).toBe(10_000_000n);
  });

  it('deja a la pasarela solo la diferencia entre total, reserva y plataforma', () => {
    const totals = computeCardTotals(10_000_000n, CONTRACT_RATES, COP_STEP);

    const gatewayKeeps =
      totals.totalMinor - totals.bookingAmountMinor - totals.platformFeeMinor;

    expect(gatewayKeeps).toBe(417_700n);
    // 2,64 % de 106.827 + 690, con IVA del 19 % sobre esa comisión.
    expect(totals.gatewayFeeEstimatedMinor).toBe(417_718n);
    // La estimación y el residuo real difieren solo por el redondeo al peso.
    expect(
      totals.gatewayFeeEstimatedMinor - gatewayKeeps,
    ).toBeLessThanOrEqual(100n);
  });

  it('el local recibe el valor de la reserva y la plataforma su fee completo', () => {
    const totals = computeCardTotals(10_000_000n, CONTRACT_RATES, COP_STEP);

    // Nada de esto se descuenta de la sede ni del 2,65 %: sale del total.
    expect(totals.totalMinor).toBeGreaterThan(
      totals.bookingAmountMinor + totals.platformFeeMinor,
    );
    expect(totals.platformFeeMinor).toBe(265_000n);
  });

  it('sin paso de redondeo conserva los centavos', () => {
    const exact = computeCardTotals(10_000_000n, CONTRACT_RATES);
    const rounded = computeCardTotals(10_000_000n, CONTRACT_RATES, COP_STEP);

    expect(exact.totalMinor).toBe(10_682_718n);
    expect(rounded.totalMinor).toBe(10_682_700n);
  });

  it('toma las tarifas de la configuración, no de constantes', () => {
    const zeroFees = computeCardTotals(5_000_000n, {
      platformFeeRate: 0,
      gatewayFeeRate: 0,
      gatewayFixedFeeMinor: 0n,
      ivaRate: 0,
    });

    expect(zeroFees.totalMinor).toBe(5_000_000n);
    expect(zeroFees.platformFeeMinor).toBe(0n);
    expect(zeroFees.gatewayFeeEstimatedMinor).toBe(0n);
  });

  it('respeta un IVA distinto sobre la comisión', () => {
    const withoutIva = computeCardTotals(
      10_000_000n,
      { ...CONTRACT_RATES, ivaRate: 0 },
      COP_STEP,
    );
    const withIva = computeCardTotals(10_000_000n, CONTRACT_RATES, COP_STEP);

    expect(withIva.totalMinor).toBeGreaterThan(withoutIva.totalMinor);
    expect(withIva.gatewayFeeEstimatedMinor).toBeGreaterThan(
      withoutIva.gatewayFeeEstimatedMinor,
    );
  });

  it('rechaza montos no positivos y tarifas fuera de rango', () => {
    expect(() => computeCardTotals(0n, CONTRACT_RATES)).toThrow(RangeError);
    expect(() =>
      computeCardTotals(1_000n, { ...CONTRACT_RATES, platformFeeRate: 1.5 }),
    ).toThrow(RangeError);
    expect(() =>
      computeCardTotals(1_000n, { ...CONTRACT_RATES, gatewayFeeRate: -0.1 }),
    ).toThrow(RangeError);
  });
});

describe('roundingStepForCurrency', () => {
  it('redondea COP al peso y deja el resto con centavos', () => {
    expect(roundingStepForCurrency('COP')).toBe(100n);
    expect(roundingStepForCurrency('cop')).toBe(100n);
    expect(roundingStepForCurrency('USD')).toBe(1n);
  });
});
