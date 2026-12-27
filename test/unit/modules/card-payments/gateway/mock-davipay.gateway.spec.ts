import type { DavipayConfig } from '@/config/app-config.service';
import {
  MockDavipayGateway,
} from '@/modules/card-payments/gateway/mock-davipay.gateway';

const CONFIG: DavipayConfig = {
  baseUrl: 'https://gateway.test',
  validationBaseUrl: null,
  checkoutScriptUrl: 'https://gateway.test/checkout.js',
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
