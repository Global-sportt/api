import { BadRequestException } from '@nestjs/common';
import {
  decodeBookingListCursor,
  encodeBookingListCursor,
} from '@/modules/bookings/booking-list-cursor';
import { CURSOR_BOOKING_ID } from './mocks/booking-fixtures';


describe('booking-list-cursor', () => {
  it('codifica y decodifica un cursor estable', () => {
    const encoded = encodeBookingListCursor({
      startsAt: '2026-11-10T15:00:00.000Z',
      id: CURSOR_BOOKING_ID,
    });
    expect(decodeBookingListCursor(encoded)).toEqual({
      startsAt: '2026-11-10T15:00:00.000Z',
      id: CURSOR_BOOKING_ID,
    });
  });

  it('rechaza cursor opaco o payload incompleto', () => {
    expect(() => decodeBookingListCursor('%%%')).toThrow(BadRequestException);

    const sinId = encodeBookingListCursor({
      startsAt: '2026-11-10T15:00:00.000Z',
      id: '',
    });
    expect(() => decodeBookingListCursor(sinId)).toThrow(BadRequestException);

    const fechaInvalida = Buffer.from(
      JSON.stringify({ startsAt: 'x', id: 'id-1' }),
      'utf8',
    ).toString('base64url');
    expect(() => decodeBookingListCursor(fechaInvalida)).toThrow(
      BadRequestException,
    );

    const idInvalido = Buffer.from(
      JSON.stringify({
        startsAt: '2026-11-10T15:00:00.000Z',
        id: '00000000-0000-4000-8000', // truncado
      }),
      'utf8',
    ).toString('base64url');
    expect(() => decodeBookingListCursor(idInvalido)).toThrow(
      BadRequestException,
    );
  });
});