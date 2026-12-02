import { createHash } from 'node:crypto';
import {
  parseDavipayConfirmation,
  verifyDavipaySignature,
} from './davipay.protocol';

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
    x_amount: '106827.18',
    x_currency_code: 'COP',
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
          currency: 'COP',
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
      amountMinor: 10_682_718n,
      currency: 'COP',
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
});
