import {
  decodeOpaqueJsonCursor,
  encodeOpaqueJsonCursor,
  parseIsoInstant,
} from '@/common/pagination/opaque-json-cursor';

export interface BookingListCursor {
  startsAt: string;
  id: string;
}

export function encodeBookingListCursor(cursor: BookingListCursor): string {
  return encodeOpaqueJsonCursor(cursor);
}

export function decodeBookingListCursor(encoded: string): BookingListCursor {
  return decodeOpaqueJsonCursor(
    encoded,
    (value) => {
      const record = value as Partial<BookingListCursor>;
      const startsAt = parseIsoInstant(record.startsAt);
      if (typeof record.id !== 'string' || !record.id) {
        throw new Error('invalid id');
      }
      return { startsAt, id: record.id };
    },
    'cursor de paginación inválido.',
  );
}