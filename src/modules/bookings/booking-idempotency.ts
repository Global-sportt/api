import { createHash } from 'node:crypto';
import type { PaymentMethod } from '@prisma/client';
export { normalizeIdempotencyKey } from '@/common/http/idempotency-key';

// v2: incluye el método de pago en la identidad canónica. Una clave usada con
// otro método es una petición distinta y debe responder IDEMPOTENCY_KEY_REUSED.
export const BOOKING_REQUEST_HASH_VERSION = 2;

export interface BookingRequestIdentity {
  establishmentId: string;
  spaceId: string;
  playerId: string;
  startsAt: Date | string;
  endsAt: Date | string;
  paymentMethod: PaymentMethod;
  /**
   * Código de descuento normalizado. Opcional y compatible hacia atrás: una
   * petición sin código conserva el hash exacto de la versión 2, así que las
   * claves de idempotencia ya emitidas siguen reproduciéndose. Con código, el
   * hash cambia porque el importe final también cambia.
   */
  discountCode?: string | null;
}

/**
 * Canonical request identity:
 * - UTC ISO-8601 instants with milliseconds (`.000Z`).
 * - Fixed, sorted keys and an explicit schema version, so a future field
 *   addition cannot silently reuse an old hash.
 */
export function canonicalBookingRequest(input: BookingRequestIdentity): string {
  const payload = {
    version: BOOKING_REQUEST_HASH_VERSION,
    // UUIDs are case-insensitive in PostgreSQL. Normalizing here keeps the
    // same logical request hashable across clients that send uppercase UUIDs.
    establishmentId: input.establishmentId.toLowerCase(),
    spaceId: input.spaceId.toLowerCase(),
    playerId: input.playerId.toLowerCase(),
    startsAt: toUtcIso(input.startsAt),
    endsAt: toUtcIso(input.endsAt),
    paymentMethod: input.paymentMethod,
    // Only present when a discount code was sent. Keeping the key out of the
    // payload otherwise preserves the pre-discount canonical form.
    ...(input.discountCode ? { discountCode: input.discountCode } : {}),
  };

  return JSON.stringify(payload, Object.keys(payload).sort());
}

export function computeBookingRequestHash(
  input: BookingRequestIdentity,
): string {
  return createHash('sha256')
    .update(canonicalBookingRequest(input), 'utf8')
    .digest('hex');
}

export function toUtcIso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new RangeError(`Instante inválido: ${String(value)}`);
  }
  return date.toISOString();
}
