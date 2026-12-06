import {
  decodeOpaqueJsonCursor,
  encodeOpaqueJsonCursor,
  parseIsoInstant,
  parseUuid,
} from '@/common/pagination/opaque-json-cursor';

export interface PaymentMovementCursor {
  startsAt: string;
  bookingId: string;
}

export function encodePaymentMovementCursor(
  cursor: PaymentMovementCursor,
): string {
  return encodeOpaqueJsonCursor(cursor);
}

export function decodePaymentMovementCursor(
  encoded: string,
): PaymentMovementCursor {
  return decodeOpaqueJsonCursor(
    encoded,
    (value) => {
      const record = value as Partial<PaymentMovementCursor>;
      const startsAt = parseIsoInstant(record.startsAt);
      const bookingId = parseUuid(record.bookingId);
      return { startsAt, bookingId };
    },
    'cursor de paginación inválido.',
  );
}