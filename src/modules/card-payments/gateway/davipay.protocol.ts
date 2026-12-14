import { createHash, timingSafeEqual } from 'node:crypto';
import type { DavipayConfig } from '@/config/app-config.service';
import { AppError } from '@/common/errors/app-error';
import { parseGatewayAmount } from './gateway-amount';

/**
 * DaviPay (ePayco) wire protocol, kept pure so both the HTTP client and the
 * test double share exactly the same parsing and signature rules. The only
 * thing the mock replaces is the outbound session call.
 */

export type GatewayPaymentStatus =
  | 'approved'
  | 'declined'
  | 'pending'
  | 'failed';

export interface GatewayConfirmation {
  /** Our reference: `x_id_invoice`, the invoice sent when the session started. */
  reference: string;
  /** Gateway payment reference (`x_ref_payco`). */
  providerRef: string | null;
  /** Gateway transaction id (`x_transaction_id`). */
  providerTransactionId: string;
  status: GatewayPaymentStatus;
  /** Raw gateway status, stored for support. */
  rawStatus: string;
  /** Charged amount in minor units, when the payload carries it. */
  amountMinor: bigint | null;
  currency: string | null;
  /** `x_test_request`: the provider flags sandbox transactions. */
  test: boolean;
}

const STATUS_MAP: Record<string, GatewayPaymentStatus> = {
  Aceptada: 'approved',
  Rechazada: 'declined',
  Pendiente: 'pending',
  Fallida: 'failed',
};

type Payload = Record<string, unknown>;

function readString(payload: Payload, key: string): string | null {
  const value = payload[key];
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/**
 * Signature documented by the provider:
 *
 *   sha256(customerId ^ pKey ^ x_ref_payco ^ x_transaction_id ^ x_amount ^ x_currency_code)
 *
 * Compared in constant time: a mismatch is a forged or corrupted webhook, not a
 * processing error, and it must never reach the domain.
 */
export function verifyDavipaySignature(
  payload: Payload,
  config: Pick<DavipayConfig, 'customerId' | 'pKey'>,
): boolean {
  const signature = readString(payload, 'x_signature');
  if (!signature) return false;

  const parts = [
    config.customerId,
    config.pKey,
    readString(payload, 'x_ref_payco') ?? '',
    readString(payload, 'x_transaction_id') ?? '',
    readString(payload, 'x_amount') ?? '',
    readString(payload, 'x_currency_code') ?? '',
  ];

  const expected = createHash('sha256').update(parts.join('^')).digest('hex');
  const received = signature.toLowerCase();
  if (expected.length !== received.length) return false;

  return timingSafeEqual(Buffer.from(expected), Buffer.from(received));
}

/**
 * Importe de una confirmación firmada: el campo ausente sigue siendo `null`,
 * pero un importe presente e ilegible es un 400 y no un campo ausente.
 * Tratarlo como ausente saltaría la conciliación del monto en los tres
 * consumidores (reservas, inscripciones y suscripciones).
 */
function confirmationAmountMinor(
  raw: string | null,
  currency: string | null,
): bigint | null {
  const parsed = parseGatewayAmount(raw, currency);
  if (parsed.status === 'invalid') {
    throw new AppError(
      400,
      'INVALID_GATEWAY_AMOUNT',
      `La confirmación trae un importe no representable: ${parsed.reason}.`,
    );
  }
  return parsed.status === 'valid' ? parsed.minor : null;
}

/**
 * Importe del registro del proveedor: si no se puede leer, el registro no
 * autentica el resultado y el webhook responde reintentable sin aplicar nada.
 */
function providerAmountMinor(
  raw: string | null,
  currency: string | null,
): bigint | null {
  const parsed = parseGatewayAmount(raw, currency);
  if (parsed.status === 'invalid') {
    throw verificationUnavailable(
      `el registro trae un importe no representable (${parsed.reason})`,
    );
  }
  return parsed.status === 'valid' ? parsed.minor : null;
}

/**
 * Provider's own record of a transaction, as answered by the validation
 * endpoint (`GET /validation/v1/reference/{ref_payco}`).
 *
 * The signature covers `x_ref_payco`, `x_transaction_id`, the amount and the
 * currency only: neither the invoice (`x_id_invoice`) nor the result
 * (`x_response`) is signed, so a caller can attach any invoice and claim any
 * outcome over a real signed transaction. This record is the provider's own
 * account of the transaction and the only thing that authenticates both.
 */
export interface DavipayProviderRecord {
  reference: string | null;
  providerRef: string | null;
  providerTransactionId: string | null;
  rawStatus: string | null;
  status: GatewayPaymentStatus | null;
  amountMinor: bigint | null;
  currency: string | null;
  test: boolean | null;
}

/** Fields the record must carry before it can authenticate anything. */
const AUTHENTICATING_FIELDS = [
  'reference',
  'providerRef',
  'providerTransactionId',
  'status',
  'amountMinor',
  'currency',
] as const;

/** ePayco answers `{ success, data: { x_* } }`; a bare record is accepted too. */
function providerPayload(body: unknown): Payload | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;

  const envelope = body as Payload;
  if (envelope.success === false) return null;

  const data = envelope.data;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return data as Payload;
  }
  if ('x_response' in envelope || 'x_ref_payco' in envelope) return envelope;
  return null;
}

/**
 * Normalises the validation payload. `null` means the provider did not answer
 * with a usable record: nothing can be authenticated from it.
 */
export function parseDavipayProviderRecord(
  body: unknown,
): DavipayProviderRecord | null {
  const data = providerPayload(body);
  if (!data) return null;

  const rawStatus = readString(data, 'x_response');
  const testFlag = readString(data, 'x_test_request');
  const currency = readString(data, 'x_currency_code');

  return {
    reference: readString(data, 'x_id_invoice'),
    providerRef: readString(data, 'x_ref_payco'),
    providerTransactionId: readString(data, 'x_transaction_id'),
    rawStatus,
    status: rawStatus ? (STATUS_MAP[rawStatus] ?? null) : null,
    amountMinor: providerAmountMinor(readString(data, 'x_amount'), currency),
    currency,
    test: testFlag === null ? null : testFlag === 'true',
  };
}

/**
 * Importe y moneda que el registro del proveedor autentica. Son los campos
 * firmados y los únicos con los que se concilia el cobro.
 */
export interface DavipayAuthenticatedAmount {
  amountMinor: bigint;
  currency: string;
}

/**
 * Compares the provider's record with the confirmation being applied.
 *
 * - A record that cannot authenticate anything (absent, unparsable or missing
 *   a required field) throws a retryable 502: the caller keeps the charge as it
 *   is and the provider can deliver the webhook again.
 * - A record that contradicts the confirmation is a forged or crossed webhook
 *   and throws 409; it must not move a payment, a period or a plan.
 *
 * Devuelve el importe y la moneda del registro —no solo comprueba— porque el
 * aviso puede no traerlos y el consumidor necesita los autenticados para
 * conciliar el cobro.
 */
export function assertDavipayRecordMatches(
  confirmation: GatewayConfirmation,
  record: DavipayProviderRecord | null,
): DavipayAuthenticatedAmount {
  if (!record) {
    throw verificationUnavailable('sin registro del proveedor');
  }
  for (const field of AUTHENTICATING_FIELDS) {
    if (record[field] === null) {
      throw verificationUnavailable(`el registro no trae ${field}`);
    }
  }

  const mismatched = mismatchedField(confirmation, record);
  if (mismatched) {
    throw new AppError(
      409,
      'GATEWAY_VERIFICATION_MISMATCH',
      'La pasarela no confirma la transacción recibida.',
      { field: mismatched, retryable: false },
    );
  }

  // El bucle de arriba ya exige ambos campos; el chequeo explícito lo deja
  // escrito para el tipo.
  if (record.amountMinor === null || record.currency === null) {
    throw verificationUnavailable('el registro no autentica el importe ni la moneda');
  }

  return { amountMinor: record.amountMinor, currency: record.currency };
}

/** The field that contradicts the confirmation, or null when everything agrees. */
function mismatchedField(
  confirmation: GatewayConfirmation,
  record: DavipayProviderRecord,
): string | null {
  if (record.reference !== confirmation.reference) return 'x_id_invoice';
  if (record.providerTransactionId !== confirmation.providerTransactionId) {
    return 'x_transaction_id';
  }
  if (
    confirmation.providerRef !== null &&
    record.providerRef !== confirmation.providerRef
  ) {
    return 'x_ref_payco';
  }
  // An approval the provider still reports as pending is not a forgery to
  // reject forever, just a result that cannot be authenticated yet.
  if (confirmation.status === 'approved' && record.status === 'pending') {
    throw verificationUnavailable('el proveedor aún reporta la transacción como pendiente');
  }
  if (record.status !== confirmation.status) return 'x_response';
  if (
    confirmation.amountMinor !== null &&
    record.amountMinor !== confirmation.amountMinor
  ) {
    return 'x_amount';
  }
  if (
    confirmation.currency !== null &&
    record.currency !== null &&
    record.currency.toUpperCase() !== confirmation.currency.toUpperCase()
  ) {
    return 'x_currency_code';
  }
  if (record.test !== null && record.test !== confirmation.test) {
    return 'x_test_request';
  }
  return null;
}

/** Retryable failure: no mutation, the provider may deliver the webhook again. */
export function verificationUnavailable(reason: string): AppError {
  return new AppError(
    502,
    'GATEWAY_VERIFICATION_UNAVAILABLE',
    'No se pudo autenticar el resultado con la pasarela.',
    { reason, retryable: true },
  );
}

/**
 * Validates and normalises a provider confirmation. Throws 400 for a bad
 * signature or an unusable payload; the caller decides what to do with it.
 */
export function parseDavipayConfirmation(
  payload: Payload,
  config: Pick<DavipayConfig, 'customerId' | 'pKey'>,
): GatewayConfirmation {
  if (!verifyDavipaySignature(payload, config)) {
    throw new AppError(
      400,
      'INVALID_GATEWAY_SIGNATURE',
      'La firma de la confirmación no es válida.',
    );
  }

  const reference = readString(payload, 'x_id_invoice');
  const transactionId = readString(payload, 'x_transaction_id');
  const rawStatus = readString(payload, 'x_response');

  if (!reference || !transactionId || !rawStatus) {
    throw new AppError(
      400,
      'INVALID_GATEWAY_PAYLOAD',
      'La confirmación no trae referencia, transacción o estado.',
    );
  }

  const status = STATUS_MAP[rawStatus];
  if (!status) {
    throw new AppError(
      400,
      'INVALID_GATEWAY_STATUS',
      `Estado de la pasarela no reconocido: ${rawStatus}.`,
    );
  }

  return {
    reference,
    providerRef: readString(payload, 'x_ref_payco'),
    providerTransactionId: transactionId,
    status,
    rawStatus,
    amountMinor: confirmationAmountMinor(
      readString(payload, 'x_amount'),
      readString(payload, 'x_currency_code'),
    ),
    currency: readString(payload, 'x_currency_code'),
    test: readString(payload, 'x_test_request') === 'true',
  };
}
