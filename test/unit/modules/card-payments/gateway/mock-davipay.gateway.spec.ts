import type { DavipayConfig } from '@/config/app-config.service';
import {
  MockDavipayGateway,
} from '@/modules/card-payments/gateway/mock-davipay.gateway';
import { GATEWAY_BASE_URL, GATEWAY_CHECKOUT_SCRIPT_URL } from '../mocks/card-payment-fixtures';


const CONFIG: DavipayConfig = {
  baseUrl: GATEWAY_BASE_URL,
  validationBaseUrl: null,
  checkoutScriptUrl: GATEWAY_CHECKOUT_SCRIPT_URL,
  publicKey: 'pub',
  privateKey: 'priv',
  customerId: 'customer',
  pKey: 'pkey',
  testMode: true,
  rejectInternational: false,
  internationalSurchargeRate: 0.008,
};

describe('MockDavipayGateway — verificación del resultado', () => {
  it('en sandbox no consulta a nadie: no hay proveedor detrás del doble', async () => {
    const gateway = new MockDavipayGateway(CONFIG);

    await expect(gateway.verifyConfirmation()).resolves.toBeUndefined();
  });

  it('en modo real falla cerrado en lugar de aprobar dinero sin autenticar', async () => {
    const gateway = new MockDavipayGateway({ ...CONFIG, testMode: false });

    await expect(gateway.verifyConfirmation()).rejects.toMatchObject({
      status: 502,
      code: 'GATEWAY_VERIFICATION_UNAVAILABLE',
    });
  });
});
