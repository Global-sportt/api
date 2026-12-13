import {
  decodeOpaqueJsonCursor,
  encodeOpaqueJsonCursor,
  parseIsoInstant,
  parseUuid,
} from '@/common/pagination/opaque-json-cursor';

/**
 * Cursor del listado de convocatorias abiertas.
 *
 * Ordenar por `createdAt` y desempatar por `id` hace la página estable aunque
 * dos convocatorias compartan instante de creación (el `now()` de la base es
 * idéntico dentro de la misma transacción).
 */
export interface CallsListCursor {
  createdAt: string;
  id: string;
}

export function encodeCallsListCursor(cursor: CallsListCursor): string {
  return encodeOpaqueJsonCursor(cursor);
}

export function decodeCallsListCursor(encoded: string): CallsListCursor {
  return decodeOpaqueJsonCursor(
    encoded,
    (value) => {
      const record = value as Partial<CallsListCursor>;
      return {
        createdAt: parseIsoInstant(record.createdAt),
        id: parseUuid(record.id),
      };
    },
    'cursor de paginación inválido.',
  );
}
