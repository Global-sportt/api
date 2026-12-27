import {
  parseGatewayAmount,
} from '@/modules/card-payments/gateway/gateway-amount';

describe('parseGatewayAmount', () => {
  it('convierte un importe decimal exacto a la unidad mínima', () => {
    expect(parseGatewayAmount('50000.00', 'COP')).toEqual({
      status: 'valid',
      minor: 50_000n,
    });
    expect(parseGatewayAmount('106827.18', 'USD')).toEqual({
      status: 'valid',
      minor: 10_682_718n,
    });
    expect(parseGatewayAmount('0', 'COP')).toEqual({ status: 'valid', minor: 0n });
  });

  it('acepta los ceros finales que no cambian el importe', () => {
    for (const raw of ['50000.0', '50000.00', '50000.000']) {
      expect(parseGatewayAmount(raw, 'COP')).toEqual({
        status: 'valid',
        minor: 50_000n,
      });
    }
    // COP no admite decimales, pero `123.000` sigue siendo 123 pesos.
    expect(parseGatewayAmount('123.000', 'COP')).toEqual({
      status: 'valid',
      minor: 123n,
    });
    expect(parseGatewayAmount('12.500', 'USD')).toEqual({
      status: 'valid',
      minor: 1_250n,
    });
  });

  it('no redondea una fracción irrepresentable', () => {
    for (const [raw, currency] of [
      ['50000.5', 'COP'],
      ['50000.05', 'COP'],
      ['1.005', 'USD'],
      ['0.001', 'USD'],
    ]) {
      const parsed = parseGatewayAmount(raw, currency);
      expect(parsed.status).toBe('invalid');
    }
  });

  it('rechaza un importe que no es un decimal en lugar de adivinarlo', () => {
    for (const raw of ['', ' ', 'abc', '-100', '+100', '1e5', '50.000,00', '5 000']) {
      expect(parseGatewayAmount(raw, 'COP').status).toBe('invalid');
    }
  });

  it('solo la ausencia del campo es `absent`', () => {
    expect(parseGatewayAmount(null, 'COP')).toEqual({ status: 'absent' });
  });
});
