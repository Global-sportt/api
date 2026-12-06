import { BadRequestException } from '@nestjs/common';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Límites de año de `timestamptz` en PostgreSQL (docs § 8.5). */
const PG_TIMESTAMPTZ_MIN_YEAR = -4712;
const PG_TIMESTAMPTZ_MAX_YEAR = 294_276;

export function encodeOpaqueJsonCursor<T extends object>(value: T): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function decodeOpaqueJsonCursor<T>(
  encoded: string,
  parse: (value: unknown) => T,
  invalidMessage: string,
): T {
  try {
    const json = Buffer.from(encoded, 'base64url').toString('utf8');
    return parse(JSON.parse(json) as unknown);
  } catch (error) {
    if (error instanceof BadRequestException) {
      throw error;
    }
    throw new BadRequestException({
      code: 'VALIDATION_ERROR',
      message: invalidMessage,
    });
  }
}

export function parseIsoInstant(value: unknown): string {
  if (typeof value !== 'string' || !value) {
    throw new Error('invalid instant');
  }
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) {
    throw new Error('invalid instant date');
  }
  const year = instant.getUTCFullYear();
  if (year < PG_TIMESTAMPTZ_MIN_YEAR || year > PG_TIMESTAMPTZ_MAX_YEAR) {
    throw new Error('instant out of postgres range');
  }
  return instant.toISOString();
}

export function parseUuid(value: unknown): string {
  if (typeof value !== 'string' || !value) {
    throw new Error('invalid uuid');
  }
  if (!UUID_PATTERN.test(value)) {
    throw new Error('invalid uuid');
  }
  return value.toLowerCase();
}