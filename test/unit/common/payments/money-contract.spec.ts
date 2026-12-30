import {
  currencyExponent,
  toGatewayAmount,
  fromGatewayAmount,
} from '@/common/payments/card-totals';
import { parseGatewayAmount } from '@/modules/card-payments/gateway/gateway-amount';
import { moneyCases } from './mocks/money-contract.mock';

describe('contrato monetario de extremo a extremo', () => {
  it.each(moneyCases)(
    '$currency conserva el importe al enviarlo y conciliarlo',
    ({ currency, exponent, minor, gateway, text }) => {
      expect(currencyExponent(currency)).toBe(exponent);
      expect(toGatewayAmount(minor, currency)).toBe(gateway);
      expect(fromGatewayAmount(gateway, currency)).toBe(minor);
      expect(parseGatewayAmount(text, currency)).toEqual({
        status: 'valid',
        minor,
      });
    },
  );
});
