import {
  decodeOpaqueJsonCursor,
  encodeOpaqueJsonCursor,
  parseIsoInstant,
  parseUuid,
} from '@/common/pagination/opaque-json-cursor';

export interface VenueReviewListCursor {
  createdAt: string;
  id: string;
}

export function encodeVenueReviewListCursor(
  cursor: VenueReviewListCursor,
): string {
  return encodeOpaqueJsonCursor(cursor);
}

export function decodeVenueReviewListCursor(
  encoded: string,
): VenueReviewListCursor {
  return decodeOpaqueJsonCursor(
    encoded,
    (value) => {
      const record = value as Partial<VenueReviewListCursor>;
      return {
        createdAt: parseIsoInstant(record.createdAt),
        id: parseUuid(record.id),
      };
    },
    'cursor de paginación inválido.',
  );
}
