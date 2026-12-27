import {
  computeCardTotals,
  currencyExponent,
  fromGatewayAmount,
  toGatewayAmount,
  type CardFeeRates,
} from '@/common/payments/card-totals';

const CONTRACT_RATES: CardFeeRates = {
  platformFeeRate: 0.0265,
  gatewayFeeRate: 0.0264,
  gatewayFixedFeeMinor: 690n, // 690 COP
  ivaRate: 0.19,
};

describe('computeCardTotals', () => {
  it('resuelve el ejemplo del contrato: 100.000 -> total 106.827', () => {
    const totals = computeCardTotals(100_000n, CONTRACT_RATES);

    expect(totals.totalMinor).toBe(106_827n);
    expect(totals.platformFeeMinor).toBe(2_650n);
    expect(totals.bookingAmountMinor).toBe(100_000n);
  });

  it('deja a la pasarela solo la diferencia entre total, reserva y plataforma', () => {
    const totals = computeCardTotals(100_000n, CONTRACT_RATES);

    const gatewayKeeps =
      totals.totalMinor - totals.bookingAmountMinor - totals.platformFeeMinor;

    expect(gatewayKeeps).toBe(4_177n);
    // 2,64 % de 106.827 + 690, con IVA del 19 % sobre esa comisión.
    expect(totals.gatewayFeeEstimatedMinor).toBe(4_177n);
  });

  it('el local recibe el valor de la reserva y la plataforma su fee completo', () => {
    const totals = computeCardTotals(100_000n, CONTRACT_RATES);

    // Nada de esto se descuenta de la sede ni del 2,65 %: sale del total.
    expect(totals.totalMinor).toBeGreaterThan(
      totals.bookingAmountMinor + totals.platformFeeMinor,
    );
    expect(totals.platformFeeMinor).toBe(2_650n);
  });

  it('trabaja en la unidad de cada moneda: pesos enteros y centavos', () => {
    const cop = computeCardTotals(50_000n, CONTRACT_RATES);
    const usd = computeCardTotals(10_000n, CONTRACT_RATES);

    // COP no tiene centavos en circulación: el total es un peso entero.
    expect(cop.totalMinor).toBe(53_837n);
    expect(cop.platformFeeMinor).toBe(1_325n);
    // USD conserva los centavos: 100,00 -> 114,46.
    expect(usd.totalMinor).toBe(11_446n);
    expect(usd.platformFeeMinor).toBe(265n);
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
    const withoutIva = computeCardTotals(100_000n, {
      ...CONTRACT_RATES,
      ivaRate: 0,
    });
    const withIva = computeCardTotals(100_000n, CONTRACT_RATES);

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

describe('conversión entre la moneda de la plataforma y la pasarela', () => {
  it('COP no tiene decimales y el resto usa centavos', () => {
    expect(currencyExponent('COP')).toBe(0);
    expect(currencyExponent('cop')).toBe(0);
    expect(currencyExponent('USD')).toBe(2);
  });

  it('envía el monto en unidades mayores', () => {
    expect(toGatewayAmount(106_827n, 'COP')).toBe(106_827);
    expect(toGatewayAmount(10_000n, 'USD')).toBe(100);
  });

  it('interpreta el monto confirmado en la unidad de la plataforma', () => {
    expect(fromGatewayAmount(106_827, 'COP')).toBe(106_827n);
    expect(fromGatewayAmount(106_827.18, 'COP')).toBe(106_827n);
    expect(fromGatewayAmount(100.5, 'USD')).toBe(10_050n);
  });
});
