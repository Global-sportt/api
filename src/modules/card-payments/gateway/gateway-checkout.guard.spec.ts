import { AppError } from '@/common/errors/app-error';
import type { AppConfigService } from '@/config/app-config.service';
import { createPaymentGateway } from './payment-gateway.factory';
import {
  LiveCheckoutGateway,
  canOpenLiveCheckout,
} from './gateway-checkout.guard';

const INPUT = {
  reference: 'cp_reference_1',
  amountMinor: 50_000n,
  currency: 'COP',
  description: 'Reserva',
  responseUrl: 'https://web.test/reservas/1',
  confirmationUrl: 'https://api.test/api/v1/webhooks/davipay',
};

function gatewaySpy() {
  return {
    createCheckoutSession: jest.fn().mockResolvedValue({
      sessionId: 'session-1',
      checkoutScriptUrl: 'https://checkout.test/script.js',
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
      { testMode: false, validationBaseUrl: 'https://validation.test' },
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
      currency: 'COP',
      test: false,
    });

    expect(inner.parseConfirmation).toHaveBeenCalledWith({});
    expect(inner.verifyConfirmation).toHaveBeenCalledTimes(1);
  });
});

describe('createPaymentGateway', () => {
  const davipay = {
    baseUrl: 'https://gateway.test',
    checkoutScriptUrl: 'https://checkout.test/script.js',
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

describe('canOpenLiveCheckout', () => {
  it('solo el modo de pruebas o una base de validación habilitan el cobro', () => {
    expect(canOpenLiveCheckout({ testMode: true, validationBaseUrl: null })).toBe(
      true,
    );
    expect(
      canOpenLiveCheckout({
        testMode: false,
        validationBaseUrl: 'https://validation.test',
      }),
    ).toBe(true);
    expect(
      canOpenLiveCheckout({ testMode: false, validationBaseUrl: null }),
    ).toBe(false);
  });
});
