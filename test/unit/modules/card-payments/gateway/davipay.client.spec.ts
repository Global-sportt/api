import { createHash } from 'node:crypto';
import { AppError } from '@/common/errors/app-error';
import type { DavipayConfig } from '@/config/app-config.service';
import { DavipayClient } from '@/modules/card-payments/gateway/davipay.client';
import { CURRENCY, EVIL_VALIDATION_URL, GATEWAY_BASE_URL, GATEWAY_CHECKOUT_SCRIPT_URL, GATEWAY_LOGIN_URL, GATEWAY_SESSION_URL, RESPONSE_URL, TEST_CONFIRMATION_URL, VALIDATION_BASE_URL, VALIDATION_REFERENCE_URL } from '../mocks/card-payment-fixtures';

const CONFIG: DavipayConfig = {
  baseUrl: GATEWAY_BASE_URL,
  validationBaseUrl: null,
  checkoutScriptUrl: GATEWAY_CHECKOUT_SCRIPT_URL,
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
  currency: CURRENCY,
  description: 'Reserva BK1',
  responseUrl: RESPONSE_URL,
  confirmationUrl: TEST_CONFIRMATION_URL,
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
    expect(login[0]).toBe(GATEWAY_LOGIN_URL);
    expect(login[1].headers.Authorization).toBe(
      `Basic ${Buffer.from('public-key:private-key').toString('base64')}`,
    );
    const create = fetchMock.mock.calls[1];
    expect(create[0]).toBe(GATEWAY_SESSION_URL);
    expect(create[1].headers.Authorization).toBe('Bearer token-1');
    expect(JSON.parse(create[1].body)).toMatchObject({
      checkout_version: '2',
      currency: CURRENCY,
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
    expect(fetchMock.mock.calls[2][0]).toBe(GATEWAY_LOGIN_URL);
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
        x_currency_code: CURRENCY,
        x_response: 'Aceptada',
        x_signature: 'invalida',
      }),
    ).toThrow(AppError);
  });
});

/** Payload firmado con las llaves de `CONFIG`. */
function signedPayload(overrides: Record<string, unknown> = {}) {
  const base = {
    x_ref_payco: 'ref-1',
    x_id_invoice: 'cp_1',
    x_transaction_id: 'tx-1',
    x_amount: '106827.00',
    x_currency_code: CURRENCY,
    x_response: 'Aceptada',
    x_test_request: 'false',
    ...overrides,
  };
  const signature = createHash('sha256')
    .update(
      [
        CONFIG.customerId,
        CONFIG.pKey,
        base.x_ref_payco,
        base.x_transaction_id,
        base.x_amount,
        base.x_currency_code,
      ].join('^'),
    )
    .digest('hex');
  return { ...base, x_signature: signature };
}

/** Respuesta con `text()`, como la lee el verificador. */
function raw(
  body: string,
  init: { ok?: boolean; status?: number; headers?: Record<string, string> } = {},
): Response {
  const headers = init.headers ?? {};
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    headers: { get: (key: string) => headers[key.toLowerCase()] ?? null },
    text: async () => body,
    json: async () => JSON.parse(body),
  } as unknown as Response;
}

function providerRecordBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    success: true,
    data: {
      x_ref_payco: 'ref-1',
      x_id_invoice: 'cp_1',
      x_transaction_id: 'tx-1',
      x_amount: '106827.00',
      x_currency_code: CURRENCY,
      x_response: 'Aceptada',
      x_test_request: 'false',
      ...overrides,
    },
  });
}

describe('DavipayClient — verificación del resultado', () => {
  it('la conciliación exige referencia y entorno correctos', async () => {
    const client = new DavipayClient(LIVE);
    fetchMock.mockResolvedValueOnce(raw(providerRecordBody()))
      .mockResolvedValueOnce(raw(providerRecordBody({x_test_request:'true'})))
      .mockResolvedValueOnce(raw(providerRecordBody({x_ref_payco:'otro'})));
    expect(await client.lookupTransaction('ref-1')).toMatchObject({
      providerTransactionId:'tx-1',reference:'cp_1',status:'approved',test:false,
    });
    expect(await client.lookupTransaction('ref-1')).toBeNull();
    expect(await client.lookupTransaction('ref-1')).toBeNull();
  });

  const LIVE: DavipayConfig = {
    ...CONFIG,
    testMode: false,
    validationBaseUrl: VALIDATION_BASE_URL,
  };
  let fetchMock: jest.Mock;
  const originalFetch = global.fetch;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('acepta la confirmación cuando el registro del proveedor coincide', async () => {
    fetchMock.mockResolvedValueOnce(raw(providerRecordBody()));
    const client = new DavipayClient(LIVE);
    const confirmation = client.parseConfirmation(signedPayload());

    await expect(client.verifyConfirmation(confirmation)).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0];
    // El host sale de la configuración: el payload no puede redirigir la consulta.
    expect(url).toBe(VALIDATION_REFERENCE_URL);
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' });
    expect(init.headers.Accept).toBe('application/json');
  });

  it('ignora cualquier URL que venga en el webhook', async () => {
    fetchMock.mockResolvedValueOnce(raw(providerRecordBody()));
    const client = new DavipayClient(LIVE);
    const confirmation = client.parseConfirmation(
      signedPayload({ x_validation_url: EVIL_VALIDATION_URL }),
    );

    await client.verifyConfirmation(confirmation);

    expect(fetchMock.mock.calls[0][0]).toBe(
      VALIDATION_REFERENCE_URL,
    );
  });

  it('rechaza con 409 una confirmación sobre otra factura', async () => {
    fetchMock.mockResolvedValueOnce(
      raw(providerRecordBody({ x_id_invoice: 'cp_otro_cobro' })),
    );
    const client = new DavipayClient(LIVE);

    await expectAppError(
      client.verifyConfirmation(client.parseConfirmation(signedPayload())),
      409,
      'GATEWAY_VERIFICATION_MISMATCH',
    );
  });

  it('rechaza con 409 un rechazo presentado sobre una transacción aprobada', async () => {
    fetchMock.mockResolvedValueOnce(raw(providerRecordBody()));
    const client = new DavipayClient(LIVE);
    const asRejection = client.parseConfirmation(
      signedPayload({ x_response: 'Rechazada' }),
    );

    await expectAppError(
      client.verifyConfirmation(asRejection),
      409,
      'GATEWAY_VERIFICATION_MISMATCH',
    );
  });

  it('falla cerrado sin URL de validación en modo real', async () => {
    const client = new DavipayClient({ ...LIVE, validationBaseUrl: null });

    await expectAppError(
      client.verifyConfirmation(client.parseConfirmation(signedPayload())),
      502,
      'GATEWAY_VERIFICATION_UNAVAILABLE',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('en sandbox sin URL configurada no consulta al proveedor', async () => {
    const client = new DavipayClient({ ...CONFIG, validationBaseUrl: null });

    await expect(
      client.verifyConfirmation(client.parseConfirmation(signedPayload())),
    ).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('no consulta nada si la confirmación no trae x_ref_payco', async () => {
    const client = new DavipayClient(LIVE);
    const confirmation = client.parseConfirmation(
      signedPayload({ x_ref_payco: undefined }),
    );

    await expectAppError(
      client.verifyConfirmation(confirmation),
      502,
      'GATEWAY_VERIFICATION_UNAVAILABLE',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('trata como no autenticable una pasarela caída', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    const client = new DavipayClient(LIVE);

    await expectAppError(
      client.verifyConfirmation(client.parseConfirmation(signedPayload())),
      502,
      'GATEWAY_VERIFICATION_UNAVAILABLE',
    );
  });

  it('trata como no autenticable una respuesta de error', async () => {
    fetchMock.mockResolvedValueOnce(raw('{}', { ok: false, status: 500 }));
    const client = new DavipayClient(LIVE);

    await expectAppError(
      client.verifyConfirmation(client.parseConfirmation(signedPayload())),
      502,
      'GATEWAY_VERIFICATION_UNAVAILABLE',
    );
  });

  it('trata como no autenticable una redirección', async () => {
    // `redirect: 'error'` hace que undici rechace la petición; el cliente no
    // sigue el redirect ni reintenta contra otro host.
    fetchMock.mockRejectedValueOnce(new TypeError('redirect mode is set to error'));
    const client = new DavipayClient(LIVE);

    await expectAppError(
      client.verifyConfirmation(client.parseConfirmation(signedPayload())),
      502,
      'GATEWAY_VERIFICATION_UNAVAILABLE',
    );
  });

  it('trata como no autenticable un cuerpo que no es JSON', async () => {
    fetchMock.mockResolvedValueOnce(raw('<html>login</html>'));
    const client = new DavipayClient(LIVE);

    await expectAppError(
      client.verifyConfirmation(client.parseConfirmation(signedPayload())),
      502,
      'GATEWAY_VERIFICATION_UNAVAILABLE',
    );
  });

  it('trata como no autenticable una respuesta fuera de tamaño', async () => {
    fetchMock.mockResolvedValueOnce(
      raw('x', { headers: { 'content-length': String(1024 * 1024) } }),
    );
    const client = new DavipayClient(LIVE);

    await expectAppError(
      client.verifyConfirmation(client.parseConfirmation(signedPayload())),
      502,
      'GATEWAY_VERIFICATION_UNAVAILABLE',
    );
  });

  it('completa el importe y la moneda del aviso con los del registro', async () => {
    fetchMock.mockResolvedValueOnce(raw(providerRecordBody()));
    const client = new DavipayClient(LIVE);
    // Aviso firmado sin `x_amount` ni `x_currency_code`: la firma se calcula
    // sobre cadenas vacías, que es lo que lee el verificador.
    const confirmation = client.parseConfirmation({
      x_ref_payco: 'ref-1',
      x_id_invoice: 'cp_1',
      x_transaction_id: 'tx-1',
      x_response: 'Aceptada',
      x_test_request: 'false',
      x_signature: createHash('sha256')
        .update(
          [CONFIG.customerId, CONFIG.pKey, 'ref-1', 'tx-1', '', ''].join('^'),
        )
        .digest('hex'),
    });

    await client.verifyConfirmation(confirmation);

    // Sin esto, el cobro se asentaba contra cualquier importe: el aviso sin
    // monto se comparaba como «cualquier monto».
    expect(confirmation.amountMinor).toBe(106_827n);
    expect(confirmation.currency).toBe(CURRENCY);
  });

  it('trata como no autenticable un registro sin estado', async () => {
    fetchMock.mockResolvedValueOnce(raw(providerRecordBody({ x_response: '' })));
    const client = new DavipayClient(LIVE);

    await expectAppError(
      client.verifyConfirmation(client.parseConfirmation(signedPayload())),
      502,
      'GATEWAY_VERIFICATION_UNAVAILABLE',
    );
  });
});
