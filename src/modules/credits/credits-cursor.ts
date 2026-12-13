import {
  decodeOpaqueJsonCursor,
  encodeOpaqueJsonCursor,
  parseIsoInstant,
  parseUuid,
} from '@/common/pagination/opaque-json-cursor';
import type { CreditCursor } from './credits.types';

export function encodeCreditCursor(cursor: CreditCursor): string {
  return encodeOpaqueJsonCursor(cursor);
}

export function decodeCreditCursor(encoded: string): CreditCursor {
  return decodeOpaqueJsonCursor(
    encoded,
    (value) => {
      const record = value as Partial<CreditCursor>;
      const createdAt = parseIsoInstant(record.createdAt);
      const id = parseUuid(record.id);
      return { createdAt, id };
    },
    'cursor de créditos inválido.',
  );
}
