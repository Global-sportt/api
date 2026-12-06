import {
  decodeBookingListCursor,
  encodeBookingListCursor,
} from './booking-list-cursor';

describe('booking-list-cursor', () => {
  it('codifica y decodifica un cursor estable', () => {
    const encoded = encodeBookingListCursor({
      startsAt: '2026-11-10T15:00:00.000Z',
      id: '00000000-0000-4000-8000-000000000099',
    });
    expect(decodeBookingListCursor(encoded)).toEqual({
      startsAt: '2026-11-10T15:00:00.000Z',
      id: '00000000-0000-4000-8000-000000000099',
    });
  });
});