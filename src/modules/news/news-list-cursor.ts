import {
  decodeOpaqueJsonCursor,
  encodeOpaqueJsonCursor,
  parseIsoInstant,
  parseUuid,
} from '@/common/pagination/opaque-json-cursor';

export interface NewsListCursor {
  publishedAt: string;
  id: string;
}

export function encodeNewsListCursor(cursor: NewsListCursor): string {
  return encodeOpaqueJsonCursor(cursor);
}

export function decodeNewsListCursor(encoded: string): NewsListCursor {
  return decodeOpaqueJsonCursor(
    encoded,
    (value) => {
      const record = value as Partial<NewsListCursor>;
      return {
        publishedAt: parseIsoInstant(record.publishedAt),
        id: parseUuid(record.id),
      };
    },
    'cursor de paginación inválido.',
  );
}
