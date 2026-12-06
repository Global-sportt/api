import {
  decodeOpaqueJsonCursor,
  encodeOpaqueJsonCursor,
  parseIsoInstant,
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
      if (typeof record.bookingId !== 'string' || !record.bookingId) {
        throw new Error('invalid bookingId');
      }
      return { startsAt, bookingId: record.bookingId };
    },
    'cursor de paginación inválido.',
  );
}