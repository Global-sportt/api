import { AppError } from '@/common/errors/app-error';
import type { DavipayConfig } from '@/config/app-config.service';
import { DavipayClient } from './davipay.client';

const CONFIG: DavipayConfig = {
  baseUrl: 'https://gateway.test',
  validationBaseUrl: null,
  checkoutScriptUrl: 'https://gateway.test/checkout.js',
  publicKey: 'public-key',
  privateKey: 'private-key',
  customerId: 'customer-id',
  pKey: 'p-key',
  testMode: true,
  rejectInternational: false,
  internationalSurchargeRate: 0.008,
};

const INPUT = {
  reference: 'cp_1',
  amountMinor: 106_827n,
  currency: 'COP',
  description: 'Reserva BK1',
  responseUrl: 'https://web.test/reservas/1',
  confirmationUrl: 'https://api.test/api/v1/webhooks/davipay',
};

function ok(body: unknown): Response {
  return { ok: true, json: async () => body } as unknown as Response;
}

function failure(status: number): Response {
  return { ok: false, status, json: async () => ({}) } as unknown as Response;
}

async function expectAppError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  try {
    await promise;
    throw new Error(`Se esperaba un AppError ${status} ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.getStatus()).toBe(status);
    expect(appError.code).toBe(code);
  }
}

describe('DavipayClient', () => {
  let fetchMock: jest.Mock;
  const originalFetch = global.fetch;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('autentica con Basic y crea la sesión con el monto en unidades mayores', async () => {
    fetchMock
      .mockResolvedValueOnce(ok({ token: 'token-1' }))
      .mockResolvedValueOnce(ok({ success: true, data: { sessionId: 'sess-1' } }));
    const client = new DavipayClient(CONFIG);

    const session = await client.createCheckoutSession(INPUT);

    expect(session).toMatchObject({
      sessionId: 'sess-1',
      checkoutScriptUrl: CONFIG.checkoutScriptUrl,
      testMode: true,
      amountMinor: 106_827n,
    });
    const login = fetchMock.mock.calls[0];
    expect(login[0]).toBe('https://gateway.test/login');
    expect(login[1].headers.Authorization).toBe(
      `Basic ${Buffer.from('public-key:private-key').toString('base64')}`,
    );
    const create = fetchMock.mock.calls[1];
    expect(create[0]).toBe('https://gateway.test/payment/session/create');
    expect(create[1].headers.Authorization).toBe('Bearer token-1');
    expect(JSON.parse(create[1].body)).toMatchObject({
      checkout_version: '2',
      currency: 'COP',
      amount: 106_827,
      invoice: 'cp_1',
      confirmation: INPUT.confirmationUrl,
      response: INPUT.responseUrl,
    });
  });

  it('reutiliza el token mientras siga vigente', async () => {
    fetchMock
      .mockResolvedValueOnce(ok({ token: 'token-1' }))
      .mockResolvedValueOnce(ok({ success: true, data: { sessionId: 's1' } }))
      .mockResolvedValueOnce(ok({ success: true, data: { sessionId: 's2' } }));
    const client = new DavipayClient(CONFIG);

    await client.createCheckoutSession(INPUT);
    await client.createCheckoutSession(INPUT);

    const logins = fetchMock.mock.calls.filter(([url]) =>
      String(url).endsWith('/login'),
    );
    expect(logins).toHaveLength(1);
  });

  it('falla cuando la pasarela rechaza las credenciales', async () => {
    fetchMock.mockResolvedValueOnce(ok({}));
    const client = new DavipayClient(CONFIG);

    await expectAppError(
      client.createCheckoutSession(INPUT),
      502,
      'GATEWAY_AUTH_FAILED',
    );
  });

  it('falla cuando la pasarela no devuelve sessionId', async () => {
    fetchMock
      .mockResolvedValueOnce(ok({ token: 'token-1' }))
      .mockResolvedValueOnce(ok({ success: true, data: {} }));
    const client = new DavipayClient(CONFIG);

    await expectAppError(
      client.createCheckoutSession(INPUT),
      502,
      'GATEWAY_SESSION_FAILED',
    );
  });

  it('invalida el token cuando la pasarela responde con error', async () => {
    fetchMock
      .mockResolvedValueOnce(ok({ token: 'token-1' }))
      .mockResolvedValueOnce(failure(500));
    const client = new DavipayClient(CONFIG);

    await expectAppError(
      client.createCheckoutSession(INPUT),
      502,
      'GATEWAY_UNAVAILABLE',
    );

    fetchMock.mockResolvedValueOnce(ok({ token: 'token-2' }));
    fetchMock.mockResolvedValueOnce(
      ok({ success: true, data: { sessionId: 's2' } }),
    );
    await client.createCheckoutSession(INPUT);
    expect(fetchMock.mock.calls[2][0]).toBe('https://gateway.test/login');
  });

  it('falla cuando la pasarela no responde', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const client = new DavipayClient(CONFIG);

    await expectAppError(
      client.createCheckoutSession(INPUT),
      502,
      'GATEWAY_UNAVAILABLE',
    );
  });

  it('valida la firma al parsear la confirmación', () => {
    const client = new DavipayClient(CONFIG);

    expect(() =>
      client.parseConfirmation({
        x_ref_payco: '1',
        x_transaction_id: '2',
        x_amount: '106827.00',
        x_currency_code: 'COP',
        x_response: 'Aceptada',
        x_signature: 'invalida',
      }),
    ).toThrow(AppError);
  });
});
