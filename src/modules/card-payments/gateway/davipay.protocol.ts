import { createHash, timingSafeEqual } from 'node:crypto';
import type { DavipayConfig } from '@/config/app-config.service';
import { AppError } from '@/common/errors/app-error';
import { fromGatewayAmount } from '@/common/payments/card-totals';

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

/** Parses the gateway's major-unit amount into the platform's money unit. */
function parseAmountMinor(raw: string | null, currency: string | null): bigint | null {
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return fromGatewayAmount(parsed, currency ?? 'COP');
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
    amountMinor: parseAmountMinor(
      readString(payload, 'x_amount'),
      readString(payload, 'x_currency_code'),
    ),
    currency: readString(payload, 'x_currency_code'),
    test: readString(payload, 'x_test_request') === 'true',
  };
}
