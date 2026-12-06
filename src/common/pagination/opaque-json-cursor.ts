import { BadRequestException } from '@nestjs/common';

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
  return instant.toISOString();
}