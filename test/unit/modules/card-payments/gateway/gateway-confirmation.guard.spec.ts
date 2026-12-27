import { AppError } from '@/common/errors/app-error';
import type {
  GatewayConfirmation,
} from '@/modules/card-payments/gateway/davipay.protocol';
import {
  requireAuthenticGatewayResult,
} from '@/modules/card-payments/gateway/gateway-confirmation.guard';
import type {
  PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import { CURRENCY } from '../mocks/card-payment-fixtures';


const CONFIRMATION: GatewayConfirmation = {
  reference: 'cp_1',
  providerRef: 'ref-1',
  providerTransactionId: 'tx-1',
  status: 'approved',
  rawStatus: 'Aceptada',
  amountMinor: 106_827n,
  currency: CURRENCY,
  test: false,
};

function gatewayStub(): PaymentGateway {
  return {
    createCheckoutSession: jest.fn(),
    parseConfirmation: jest.fn(),
    verifyConfirmation: jest.fn().mockResolvedValue(undefined),
  } as unknown as PaymentGateway;
}

describe('requireAuthenticGatewayResult', () => {
  it('autentica el resultado con el proveedor antes de devolver el control', async () => {
    const gateway = gatewayStub();

    await requireAuthenticGatewayResult(gateway, CONFIRMATION, true);

    expect(gateway.verifyConfirmation).toHaveBeenCalledWith(CONFIRMATION);
  });

  it('en modo real rechaza una transacción de pruebas sin preguntar al proveedor', async () => {
    const gateway = gatewayStub();
    const sandbox = { ...CONFIRMATION, test: true };

    await expect(
      requireAuthenticGatewayResult(gateway, sandbox, false),
    ).rejects.toMatchObject({
      status: 400,
      code: 'GATEWAY_TEST_TRANSACTION',
    });
    expect(gateway.verifyConfirmation).not.toHaveBeenCalled();
  });

  it('en sandbox acepta la transacción de pruebas y la autentica igual', async () => {
    const gateway = gatewayStub();
    const sandbox = { ...CONFIRMATION, test: true };

    await requireAuthenticGatewayResult(gateway, sandbox, true);

    expect(gateway.verifyConfirmation).toHaveBeenCalledWith(sandbox);
  });

  it('propaga el fallo de autenticación tal cual, para que el webhook reintente', async () => {
    const gateway = gatewayStub();
    const unavailable = new AppError(
      502,
      'GATEWAY_VERIFICATION_UNAVAILABLE',
      'No se pudo autenticar el resultado con la pasarela.',
      { retryable: true },
    );
    (gateway.verifyConfirmation as jest.Mock).mockRejectedValueOnce(unavailable);

    await expect(
      requireAuthenticGatewayResult(gateway, CONFIRMATION, true),
    ).rejects.toBe(unavailable);
  });
});
