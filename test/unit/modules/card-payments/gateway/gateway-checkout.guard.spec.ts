import { AppError } from '@/common/errors/app-error';
import type { AppConfigService } from '@/config/app-config.service';
import {
  createPaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.factory';
import {
  LiveCheckoutGateway,
  canOpenLiveCheckout,
} from '@/modules/card-payments/gateway/gateway-checkout.guard';
import { CURRENCY, GATEWAY_BASE_URL, RESPONSE_URL, TEST_CHECKOUT_SCRIPT_URL, TEST_CONFIRMATION_URL, VALIDATION_BASE_URL, VALIDATION_REFERENCE_URL } from '../mocks/card-payment-fixtures';


const INPUT = {
  reference: 'cp_reference_1',
  amountMinor: 50_000n,
  currency: CURRENCY,
  description: 'Reserva',
  responseUrl: RESPONSE_URL,
  confirmationUrl: TEST_CONFIRMATION_URL,
};

function gatewaySpy() {
  return {
    createCheckoutSession: jest.fn().mockResolvedValue({
      sessionId: 'session-1',
      checkoutScriptUrl: TEST_CHECKOUT_SCRIPT_URL,
      testMode: false,
      amountMinor: 50_000n,
    }),
    parseConfirmation: jest.fn().mockReturnValue({ reference: 'cp_reference_1' }),
    verifyConfirmation: jest.fn().mockResolvedValue(undefined),
  };
}

function build(configuration: {
  testMode: boolean;
  validationBaseUrl: string | null;
}) {
  const inner = gatewaySpy();
  const gateway = new LiveCheckoutGateway(inner, configuration);
  return { gateway, inner };
}

describe('LiveCheckoutGateway', () => {
  it('no abre un checkout real sin base de validación', async () => {
    const { gateway, inner } = build({
      testMode: false,
      validationBaseUrl: null,
    });

    await expect(gateway.createCheckoutSession(INPUT)).rejects.toMatchObject({
      code: 'GATEWAY_VALIDATION_UNCONFIGURED',
    });
    await expect(gateway.createCheckoutSession(INPUT)).rejects.toBeInstanceOf(
      AppError,
    );
    expect(inner.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('permite el checkout en modo de pruebas y en el doble local', async () => {
    for (const configuration of [
      { testMode: true, validationBaseUrl: null },
      { testMode: false, validationBaseUrl: VALIDATION_BASE_URL },
    ]) {
      const { gateway, inner } = build(configuration);

      await expect(gateway.createCheckoutSession(INPUT)).resolves.toMatchObject({
        sessionId: 'session-1',
      });
      expect(inner.createCheckoutSession).toHaveBeenCalledWith(INPUT);
    }
  });

  it('sigue procesando las confirmaciones de cobros ya emitidos', async () => {
    // El hallazgo: bloquear las altas no puede impedir confirmar dinero que ya
    // se cobró, así que la comprobación solo cubre el alta de la sesión.
    const { gateway, inner } = build({
      testMode: false,
      validationBaseUrl: null,
    });

    expect(gateway.parseConfirmation({})).toEqual({ reference: 'cp_reference_1' });
    await gateway.verifyConfirmation({
      reference: 'cp_reference_1',
      providerRef: 'ref-1',
      providerTransactionId: 'tx-1',
      status: 'approved',
      rawStatus: 'Aceptada',
      amountMinor: 50_000n,
      currency: CURRENCY,
      test: false,
    });

    expect(inner.parseConfirmation).toHaveBeenCalledWith({});
    expect(inner.verifyConfirmation).toHaveBeenCalledTimes(1);
  });
});

describe('createPaymentGateway', () => {
  const davipay = {
    baseUrl: GATEWAY_BASE_URL,
    checkoutScriptUrl: TEST_CHECKOUT_SCRIPT_URL,
    validationBaseUrl: null,
    publicKey: 'pub',
    privateKey: 'priv',
    customerId: 'customer',
    pKey: 'pkey',
    testMode: false,
    rejectInternational: false,
    internationalSurchargeRate: 0.008,
  };

  it('envuelve el cliente real y no abre checkout sin validación', async () => {
    const gateway = createPaymentGateway({
      davipayConfig: davipay,
      davipayUseMock: false,
    } as unknown as AppConfigService);

    await expect(gateway.createCheckoutSession(INPUT)).rejects.toMatchObject({
      code: 'GATEWAY_VALIDATION_UNCONFIGURED',
    });
  });

  it('el doble local abre sesiones sin base de validación', async () => {
    const gateway = createPaymentGateway({
      davipayConfig: davipay,
      davipayUseMock: true,
    } as unknown as AppConfigService);

    await expect(gateway.createCheckoutSession(INPUT)).resolves.toMatchObject({
      sessionId: `mock-${INPUT.reference}`,
    });
  });
});

describe('LiveCheckoutGateway — consulta de conciliación', () => {
  it('delega lookupTransaction al cliente envuelto', async () => {
    const lookupTransaction = jest.fn().mockResolvedValue(null);
    const gateway = new LiveCheckoutGateway(
      { ...gatewaySpy(), lookupTransaction },
      { testMode: false, validationBaseUrl: VALIDATION_BASE_URL },
    );

    await expect(gateway.lookupTransaction('ref-1')).resolves.toBeNull();
    expect(lookupTransaction).toHaveBeenCalledWith('ref-1');
  });

  it('responde null cuando el cliente envuelto no sabe consultar', async () => {
    const { gateway } = build({ testMode: true, validationBaseUrl: null });

    await expect(gateway.lookupTransaction('ref-1')).resolves.toBeNull();
  });
});

describe('createPaymentGateway — consulta de conciliación', () => {
  const davipay = {
    baseUrl: GATEWAY_BASE_URL,
    checkoutScriptUrl: TEST_CHECKOUT_SCRIPT_URL,
    validationBaseUrl: VALIDATION_BASE_URL,
    publicKey: 'pub',
    privateKey: 'priv',
    customerId: 'customer',
    pKey: 'pkey',
    testMode: false,
    rejectInternational: false,
    internationalSurchargeRate: 0.008,
  };

  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('el adaptador real delega la consulta en el cliente DaviPay', async () => {
    const body = JSON.stringify({
      success: true,
      data: {
        x_ref_payco: 'ref-1',
        x_id_invoice: 'cp_1',
        x_transaction_id: 'tx-1',
        x_amount: '106827.00',
        x_currency_code: CURRENCY,
        x_response: 'Aceptada',
        x_test_request: 'false',
      },
    });
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => body,
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const gateway = createPaymentGateway({
      davipayConfig: davipay,
      davipayUseMock: false,
    } as unknown as AppConfigService);

    await expect(gateway.lookupTransaction?.('ref-1')).resolves.toMatchObject({
      reference: 'cp_1',
      providerRef: 'ref-1',
      providerTransactionId: 'tx-1',
      status: 'approved',
      amountMinor: 106_827n,
      currency: CURRENCY,
      test: false,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      VALIDATION_REFERENCE_URL,
      expect.objectContaining({ method: 'GET', redirect: 'error' }),
    );
  });

  it('el doble local no consulta al proveedor', async () => {
    const gateway = createPaymentGateway({
      davipayConfig: { ...davipay, validationBaseUrl: null },
      davipayUseMock: true,
    } as unknown as AppConfigService);

    expect(gateway.lookupTransaction).toBeUndefined();
  });
});

describe('canOpenLiveCheckout', () => {
  it('solo el modo de pruebas o una base de validación habilitan el cobro', () => {
    expect(canOpenLiveCheckout({ testMode: true, validationBaseUrl: null })).toBe(
      true,
    );
    expect(
      canOpenLiveCheckout({
        testMode: false,
        validationBaseUrl: VALIDATION_BASE_URL,
      }),
    ).toBe(true);
    expect(
      canOpenLiveCheckout({ testMode: false, validationBaseUrl: null }),
    ).toBe(false);
  });
});
