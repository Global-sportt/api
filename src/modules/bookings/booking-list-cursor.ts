import { BadRequestException } from '@nestjs/common';

export interface BookingListCursor {
  startsAt: string;
  id: string;
}

export function encodeBookingListCursor(cursor: BookingListCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeBookingListCursor(encoded: string): BookingListCursor {
  try {
    const json = Buffer.from(encoded, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as Partial<BookingListCursor>;
    if (
      typeof parsed.startsAt !== 'string' ||
      typeof parsed.id !== 'string' ||
      !parsed.startsAt ||
      !parsed.id
    ) {
      throw new Error('invalid cursor shape');
    }
    const startsAt = new Date(parsed.startsAt);
    if (Number.isNaN(startsAt.getTime())) {
      throw new Error('invalid cursor date');
    }
    return { startsAt: startsAt.toISOString(), id: parsed.id };
  } catch {
    throw new BadRequestException({
      code: 'VALIDATION_ERROR',
      message: 'cursor de paginación inválido.',
    });
  }
}