import { BadRequestException } from '@nestjs/common';

export interface PaymentMovementCursor {
  startsAt: string;
  bookingId: string;
}

export function encodePaymentMovementCursor(
  cursor: PaymentMovementCursor,
): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodePaymentMovementCursor(
  encoded: string,
): PaymentMovementCursor {
  try {
    const json = Buffer.from(encoded, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as Partial<PaymentMovementCursor>;
    if (
      typeof parsed.startsAt !== 'string' ||
      typeof parsed.bookingId !== 'string' ||
      !parsed.startsAt ||
      !parsed.bookingId
    ) {
      throw new Error('invalid cursor shape');
    }
    const startsAt = new Date(parsed.startsAt);
    if (Number.isNaN(startsAt.getTime())) {
      throw new Error('invalid cursor date');
    }
    return { startsAt: startsAt.toISOString(), bookingId: parsed.bookingId };
  } catch {
    throw new BadRequestException({
      code: 'VALIDATION_ERROR',
      message: 'cursor de paginación inválido.',
    });
  }
}