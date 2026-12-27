import { createHash } from 'node:crypto';
import { AppError } from '@/common/errors/app-error';
import {
  assertDavipayRecordMatches,
  parseDavipayConfirmation,
  parseDavipayProviderRecord,
  verifyDavipaySignature,
} from '@/modules/card-payments/gateway/davipay.protocol';
import { CURRENCY } from '../mocks/card-payment-fixtures';


const CONFIG = { customerId: 'cust-1', pKey: 'p-key-1' };

function sign(
  parts: {
    refPayco: string;
    transactionId: string;
    amount: string;
    currency: string;
  },
  config = CONFIG,
): string {
  return createHash('sha256')
    .update(
      [
        config.customerId,
        config.pKey,
        parts.refPayco,
        parts.transactionId,
        parts.amount,
        parts.currency,
      ].join('^'),
    )
    .digest('hex');
}

function payload(overrides: Record<string, unknown> = {}) {
  const base = {
    ref_payco: 'ref-1',
    x_ref_payco: 'ref-1',
    x_id_invoice: 'cp_reference_1',
    x_transaction_id: 'tx-1',
    // COP viaja con dos decimales en el aviso; el importe es 106827 pesos.
    x_amount: '106827.00',
    x_currency_code: CURRENCY,
    x_response: 'Aceptada',
    x_transaction_state: 'Aceptada',
    x_test_request: 'true',
  };
  const merged = { ...base, ...overrides };
  return {
    ...merged,
    x_signature:
      'x_signature' in overrides
        ? (overrides.x_signature as string)
        : sign({
            refPayco: String(merged.x_ref_payco),
            transactionId: String(merged.x_transaction_id),
            amount: String(merged.x_amount),
            currency: String(merged.x_currency_code),
          }),
  };
}

describe('verifyDavipaySignature', () => {
  it('acepta la firma documentada', () => {
    expect(verifyDavipaySignature(payload(), CONFIG)).toBe(true);
  });

  it('rechaza una firma recalculada con otra llave', () => {
    const forged = payload({
      x_signature: sign(
        {
          refPayco: 'ref-1',
          transactionId: 'tx-1',
          amount: '106827.18',
          currency: CURRENCY,
        },
        { customerId: 'cust-1', pKey: 'otra-llave' },
      ),
    });

    expect(verifyDavipaySignature(forged, CONFIG)).toBe(false);
  });

  it('rechaza cuando cambia el monto después de firmar', () => {
    const tampered = payload();
    tampered.x_amount = '1.00';

    expect(verifyDavipaySignature(tampered, CONFIG)).toBe(false);
  });

  it('rechaza payloads sin firma', () => {
    const unsigned = payload();
    delete (unsigned as Record<string, unknown>).x_signature;

    expect(verifyDavipaySignature(unsigned, CONFIG)).toBe(false);
  });
});

describe('parseDavipayConfirmation', () => {
  it('normaliza una confirmación aceptada', () => {
    const parsed = parseDavipayConfirmation(payload(), CONFIG);

    expect(parsed).toEqual({
      reference: 'cp_reference_1',
      providerRef: 'ref-1',
      providerTransactionId: 'tx-1',
      status: 'approved',
      rawStatus: 'Aceptada',
      amountMinor: 106_827n,
      currency: CURRENCY,
      test: true,
    });
  });

  it.each([
    ['Rechazada', 'declined'],
    ['Pendiente', 'pending'],
    ['Fallida', 'failed'],
  ])('mapea el estado %s a %s', (raw, expected) => {
    const parsed = parseDavipayConfirmation(payload({ x_response: raw }), CONFIG);

    expect(parsed.status).toBe(expected);
    expect(parsed.rawStatus).toBe(raw);
  });

  it('rechaza una firma inválida antes de mirar el estado', () => {
    const forged = payload({ x_signature: 'deadbeef' });

    expect(() => parseDavipayConfirmation(forged, CONFIG)).toThrow(
      /firma de la confirmación/i,
    );
  });

  it('exige referencia, transacción y estado', () => {
    const withoutInvoice = payload();
    delete (withoutInvoice as Record<string, unknown>).x_id_invoice;
    // La firma se recalculó sin el invoice porque no hace parte del mensaje
    // firmado; lo que falta es el dato de negocio.
    expect(() => parseDavipayConfirmation(withoutInvoice, CONFIG)).toThrow(
      /referencia, transacción o estado/i,
    );
  });

  it('rechaza un estado desconocido en lugar de adivinarlo', () => {
    expect(() =>
      parseDavipayConfirmation(payload({ x_response: 'En revisión' }), CONFIG),
    ).toThrow(/no reconocido/i);
  });

  it('acepta los ceros finales del importe sin cambiar el monto', () => {
    const parsed = parseDavipayConfirmation(
      payload({ x_amount: '106827.000' }),
      CONFIG,
    );

    expect(parsed.amountMinor).toBe(106_827n);
  });

  it('rechaza una fracción irrepresentable en vez de redondearla', () => {
    // Antes el redondeo convertía 106827.18 COP en 106827 y el cobro
    // conciliaba: la fracción no existe en pesos, así que no puede haber
    // cobrado ese importe.
    for (const x_amount of ['106827.5', '106827.18']) {
      const error = throwOf(() =>
        parseDavipayConfirmation(payload({ x_amount }), CONFIG),
      );

      expect(error.getStatus()).toBe(400);
      expect(error.code).toBe('INVALID_GATEWAY_AMOUNT');
    }
  });

  it('no trata un importe ilegible como campo ausente', () => {
    for (const x_amount of ['abc', '1e5', '106.827,18', '-106827']) {
      const error = throwOf(() =>
        parseDavipayConfirmation(payload({ x_amount }), CONFIG),
      );

      expect(error.code).toBe('INVALID_GATEWAY_AMOUNT');
    }

    // El campo ausente sí sigue siendo `null`: no hay nada que conciliar.
    expect(parseDavipayConfirmation(payload({ x_amount: '' }), CONFIG)).toMatchObject(
      { amountMinor: null },
    );
  });
});

/** Registro del proveedor, tal como lo devuelve el endpoint de validación. */
function providerRecord(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    data: {
      x_ref_payco: 'ref-1',
      x_id_invoice: 'cp_reference_1',
      x_transaction_id: 'tx-1',
      x_amount: '106827.00',
      x_currency_code: CURRENCY,
      x_response: 'Aceptada',
      x_test_request: 'true',
      ...overrides,
    },
  };
}

function confirmationOf(overrides: Record<string, unknown> = {}) {
  return parseDavipayConfirmation(payload(overrides), CONFIG);
}

function throwOf(run: () => void): AppError {
  try {
    run();
  } catch (error) {
    return error as AppError;
  }
  throw new Error('se esperaba un error y no hubo ninguno');
}

describe('parseDavipayProviderRecord', () => {
  it('normaliza el registro envuelto en `data`', () => {
    expect(parseDavipayProviderRecord(providerRecord())).toEqual({
      reference: 'cp_reference_1',
      providerRef: 'ref-1',
      providerTransactionId: 'tx-1',
      rawStatus: 'Aceptada',
      status: 'approved',
      amountMinor: 106_827n,
      currency: CURRENCY,
      test: true,
    });
  });

  it('acepta el registro sin sobre', () => {
    const flat = (providerRecord() as { data: Record<string, unknown> }).data;

    expect(parseDavipayProviderRecord(flat)?.reference).toBe('cp_reference_1');
  });

  it('no autentica nada cuando el proveedor responde success=false', () => {
    expect(
      parseDavipayProviderRecord({ ...providerRecord(), success: false }),
    ).toBeNull();
  });

  it('no autentica nada con un cuerpo que no es un objeto', () => {
    for (const body of [null, undefined, 'x', 42, [1, 2]]) {
      expect(parseDavipayProviderRecord(body)).toBeNull();
    }
  });

  it('deja en null lo que el registro no trae, sin inventarlo', () => {
    const partial = providerRecord({
      x_id_invoice: undefined,
      x_response: 'En revisión',
    });

    const parsed = parseDavipayProviderRecord(partial);

    expect(parsed?.reference).toBeNull();
    expect(parsed?.status).toBeNull();
  });

  it('no autentica un registro cuyo importe no se puede representar', () => {
    const error = throwOf(() =>
      parseDavipayProviderRecord(providerRecord({ x_amount: '106827.5' })),
    );

    expect(error.getStatus()).toBe(502);
    expect(error.code).toBe('GATEWAY_VERIFICATION_UNAVAILABLE');
    expect(error.details).toMatchObject({ retryable: true });
  });

  it('acepta el importe del registro con ceros finales', () => {
    expect(
      parseDavipayProviderRecord(providerRecord({ x_amount: '106827.000' }))
        ?.amountMinor,
    ).toBe(106_827n);
  });
});

describe('assertDavipayRecordMatches', () => {
  it('acepta el registro que coincide con la confirmación', () => {
    expect(() =>
      assertDavipayRecordMatches(
        confirmationOf(),
        parseDavipayProviderRecord(providerRecord()),
      ),
    ).not.toThrow();
  });

  it.each([
    ['x_id_invoice', { x_id_invoice: 'cp_otro_cobro' }],
    ['x_transaction_id', { x_transaction_id: 'tx-9' }],
    ['x_ref_payco', { x_ref_payco: 'ref-9' }],
    ['x_amount', { x_amount: '1000.00' }],
    // 1068.27 USD son los mismos 106827 minor que 106827.18 COP: solo cambia
    // la moneda, que es lo que este caso aísla.
    ['x_currency_code', { x_amount: '1068.27', x_currency_code: 'USD' }],
    ['x_response', { x_response: 'Rechazada' }],
  ])('rechaza como conflicto un registro con otro %s', (field, overrides) => {
    const error = throwOf(() =>
      assertDavipayRecordMatches(
        confirmationOf(),
        parseDavipayProviderRecord(providerRecord(overrides)),
      ),
    );

    expect(error.getStatus()).toBe(409);
    expect(error.code).toBe('GATEWAY_VERIFICATION_MISMATCH');
    expect(error.details).toMatchObject({ field });
  });

  it('compara la moneda sin distinguir mayúsculas', () => {
    expect(() =>
      assertDavipayRecordMatches(
        confirmationOf(),
        parseDavipayProviderRecord(providerRecord({ x_currency_code: 'cop' })),
      ),
    ).not.toThrow();
  });

  it('devuelve el importe y la moneda que autentica el registro', () => {
    // El consumidor concilia con estos valores: el aviso puede no traerlos y la
    // pasarela los completa desde el registro. La firma se calcula sobre cadenas
    // vacías, que es lo que ve el verificador cuando el campo falta.
    expect(
      assertDavipayRecordMatches(
        confirmationOf({
          x_amount: undefined,
          x_currency_code: undefined,
          x_signature: sign({
            refPayco: 'ref-1',
            transactionId: 'tx-1',
            amount: '',
            currency: '',
          }),
        }),
        parseDavipayProviderRecord(providerRecord()),
      ),
    ).toEqual({ amountMinor: 106_827n, currency: CURRENCY });
  });

  it('rechaza un cobro de pruebas presentado como real', () => {
    const error = throwOf(() =>
      assertDavipayRecordMatches(
        confirmationOf({ x_test_request: 'false' }),
        parseDavipayProviderRecord(providerRecord({ x_test_request: 'true' })),
      ),
    );

    expect(error.getStatus()).toBe(409);
    expect(error.details).toMatchObject({ field: 'x_test_request' });
  });

  it('trata como no autenticable un registro ausente', () => {
    const error = throwOf(() =>
      assertDavipayRecordMatches(confirmationOf(), null),
    );

    expect(error.getStatus()).toBe(502);
    expect(error.code).toBe('GATEWAY_VERIFICATION_UNAVAILABLE');
    expect(error.details).toMatchObject({ retryable: true });
  });

  it('trata como no autenticable un registro al que le falta la factura', () => {
    const error = throwOf(() =>
      assertDavipayRecordMatches(
        confirmationOf(),
        parseDavipayProviderRecord(providerRecord({ x_id_invoice: undefined })),
      ),
    );

    expect(error.getStatus()).toBe(502);
    expect(error.code).toBe('GATEWAY_VERIFICATION_UNAVAILABLE');
  });

  it('un aprobado que el proveedor aún reporta pendiente se reintenta, no se rechaza', () => {
    const error = throwOf(() =>
      assertDavipayRecordMatches(
        confirmationOf(),
        parseDavipayProviderRecord(providerRecord({ x_response: 'Pendiente' })),
      ),
    );

    expect(error.getStatus()).toBe(502);
    expect(error.code).toBe('GATEWAY_VERIFICATION_UNAVAILABLE');
    expect(error.details).toMatchObject({ retryable: true });
  });
});
