import {
  decodeOpaqueJsonCursor,
  encodeOpaqueJsonCursor,
  parseIsoInstant,
  parseUuid,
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
      const id = parseUuid(record.id);
      return { startsAt, id };
    },
    'cursor de paginación inválido.',
  );
}