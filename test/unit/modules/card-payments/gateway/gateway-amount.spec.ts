import {
  parseGatewayAmount,
} from '@/modules/card-payments/gateway/gateway-amount';
import { CURRENCY, FOREIGN_CURRENCY } from '../mocks/card-payment-fixtures';


describe('parseGatewayAmount', () => {
  it('convierte un importe decimal exacto a la unidad mínima', () => {
    expect(parseGatewayAmount('50000.00', CURRENCY)).toEqual({
      status: 'valid',
      minor: 50_000n,
    });
    expect(parseGatewayAmount('106827.18', FOREIGN_CURRENCY)).toEqual({
      status: 'valid',
      minor: 10_682_718n,
    });
    expect(parseGatewayAmount('0', CURRENCY)).toEqual({ status: 'valid', minor: 0n });
  });

  it('acepta los ceros finales que no cambian el importe', () => {
    for (const raw of ['50000.0', '50000.00', '50000.000']) {
      expect(parseGatewayAmount(raw, CURRENCY)).toEqual({
        status: 'valid',
        minor: 50_000n,
      });
    }
    // COP no admite decimales, pero `123.000` sigue siendo 123 pesos.
    expect(parseGatewayAmount('123.000', CURRENCY)).toEqual({
      status: 'valid',
      minor: 123n,
    });
    expect(parseGatewayAmount('12.500', FOREIGN_CURRENCY)).toEqual({
      status: 'valid',
      minor: 1_250n,
    });
  });

  it('no redondea una fracción irrepresentable', () => {
    for (const [raw, currency] of [
      ['50000.5', CURRENCY],
      ['50000.05', CURRENCY],
      ['1.005', FOREIGN_CURRENCY],
      ['0.001', FOREIGN_CURRENCY],
    ]) {
      const parsed = parseGatewayAmount(raw, currency);
      expect(parsed.status).toBe('invalid');
    }
  });

  it('rechaza un importe que no es un decimal en lugar de adivinarlo', () => {
    for (const raw of ['', ' ', 'abc', '-100', '+100', '1e5', '50.000,00', '5 000']) {
      expect(parseGatewayAmount(raw, CURRENCY).status).toBe('invalid');
    }
  });

  it('solo la ausencia del campo es `absent`', () => {
    expect(parseGatewayAmount(null, CURRENCY)).toEqual({ status: 'absent' });
  });
});
