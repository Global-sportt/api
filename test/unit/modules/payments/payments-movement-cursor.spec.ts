import { BadRequestException } from '@nestjs/common';
import {
  decodePaymentMovementCursor,
  encodePaymentMovementCursor,
} from '@/modules/payments/payments-movement-cursor';

describe('payments-movement-cursor', () => {
  it('codifica y decodifica un cursor estable', () => {
    const encoded = encodePaymentMovementCursor({
      startsAt: '2026-11-10T15:00:00.000Z',
      bookingId: '00000000-0000-4000-8000-000000000099',
    });
    expect(decodePaymentMovementCursor(encoded)).toEqual({
      startsAt: '2026-11-10T15:00:00.000Z',
      bookingId: '00000000-0000-4000-8000-000000000099',
    });
  });

  it('rechaza cursor malformado', () => {
    expect(() => decodePaymentMovementCursor('%%%')).toThrow(
      BadRequestException,
    );
  });

  it('rechaza bookingId que no es UUID', () => {
    const encoded = Buffer.from(
      JSON.stringify({
        startsAt: '2026-11-10T15:00:00.000Z',
        bookingId: 'not-a-uuid',
      }),
      'utf8',
    ).toString('base64url');
    expect(() => decodePaymentMovementCursor(encoded)).toThrow(
      BadRequestException,
    );
  });
});