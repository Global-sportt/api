import { BadRequestException } from '@nestjs/common';
import {
  decodeOpaqueJsonCursor,
  encodeOpaqueJsonCursor,
} from './opaque-json-cursor';

describe('opaque-json-cursor', () => {
  it('codifica y decodifica con un parser custom', () => {
    const encoded = encodeOpaqueJsonCursor({ id: 'a', n: 1 });
    expect(
      decodeOpaqueJsonCursor(encoded, (value) => {
        const record = value as { id: string; n: number };
        if (typeof record.id !== 'string' || typeof record.n !== 'number') {
          throw new Error('shape');
        }
        return record;
      }, 'inválido'),
    ).toEqual({ id: 'a', n: 1 });
  });

  it('rechaza payloads inválidos', () => {
    expect(() =>
      decodeOpaqueJsonCursor('%%%', () => ({ ok: true }), 'cursor malo'),
    ).toThrow(BadRequestException);
  });
});