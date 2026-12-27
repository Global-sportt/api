import { BadRequestException } from '@nestjs/common';
import {
  decodeOpaqueJsonCursor,
  encodeOpaqueJsonCursor,
  parseIsoInstant,
  parseUuid,
} from '@/common/pagination/opaque-json-cursor';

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

  it('propaga BadRequestException del parser sin envolverla', () => {
    const inner = new BadRequestException({
      code: 'VALIDATION_ERROR',
      message: 'campo inválido',
    });
    try {
      decodeOpaqueJsonCursor('e30', () => {
        throw inner;
      }, 'cursor malo');
      throw new Error('se esperaba BadRequestException del parser');
    } catch (error) {
      expect(error).toBe(inner);
    }
  });

  describe('parseIsoInstant', () => {
    it('normaliza un ISO válido', () => {
      expect(parseIsoInstant('2026-11-10T15:00:00.000Z')).toBe(
        '2026-11-10T15:00:00.000Z',
      );
    });

    it('rechaza valores vacíos o no string', () => {
      expect(() => parseIsoInstant('')).toThrow('invalid instant');
      expect(() => parseIsoInstant(42)).toThrow('invalid instant');
    });

    it('rechaza fechas inválidas', () => {
      expect(() => parseIsoInstant('not-a-date')).toThrow(
        'invalid instant date',
      );
    });

    it('rechaza instantes fuera del rango de timestamptz en PostgreSQL', () => {
      expect(() => parseIsoInstant('-271821-04-20T00:00:00.000Z')).toThrow(
        'instant out of postgres range',
      );
    });
  });

  describe('parseUuid', () => {
    it('normaliza un UUID válido', () => {
      expect(parseUuid('00000000-0000-4000-8000-000000000099')).toBe(
        '00000000-0000-4000-8000-000000000099',
      );
    });

    it('rechaza valores vacíos o mal formados', () => {
      expect(() => parseUuid('')).toThrow('invalid uuid');
      expect(() => parseUuid('not-a-uuid')).toThrow('invalid uuid');
    });
  });
});