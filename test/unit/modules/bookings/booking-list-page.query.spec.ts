import { BookingStatus } from '@prisma/client';
import {
  encodeBookingListCursor,
} from '@/modules/bookings/booking-list-cursor';
import {
  bookingListCursorWhere,
  bookingListFilterClauses,
  bookingListPageSize,
  findBookingListPage,
  mapBookingListPage,
} from '@/modules/bookings/booking-list-page.query';

describe('booking-list-page.query', () => {
  it('acota el tamaño de página', () => {
    expect(bookingListPageSize()).toBe(50);
    expect(bookingListPageSize(200)).toBe(100);
  });

  it('no agrega cláusulas sin filtros en el DTO', () => {
    expect(bookingListFilterClauses({})).toEqual([]);
  });

  it('arma filtros opcionales del DTO', () => {
    expect(
      bookingListFilterClauses({
        playerId: '11111111-1111-4111-8111-111111111111',
        status: BookingStatus.confirmed,
        spaceId: '22222222-2222-4222-8222-222222222222',
      }),
    ).toHaveLength(3);
  });

  it('devuelve null sin cursor', () => {
    expect(bookingListCursorWhere(undefined)).toBeNull();
  });

  it('arma continuación por cursor opaco', () => {
    const cursor = encodeBookingListCursor({
      startsAt: '2026-11-10T15:00:00.000Z',
      id: '00000000-0000-4000-8000-000000000099',
    });
    expect(bookingListCursorWhere(cursor)).toMatchObject({
      OR: expect.any(Array),
    });
  });

  it('consulta una página y mapea el slice', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'b1',
        startsAt: new Date('2026-11-10T15:00:00.000Z'),
      },
      {
        id: 'b2',
        startsAt: new Date('2026-11-10T16:00:00.000Z'),
      },
    ]);
    const prisma = { booking: { findMany } } as unknown as Parameters<
      typeof findBookingListPage
    >[0];

    const page = await findBookingListPage(prisma, {
      and: [{ establishmentId: 'est-1' }],
      query: { limit: 1 },
      select: { id: true, startsAt: true },
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 2 }),
    );
    expect(
      mapBookingListPage(page, (row) => row.id),
    ).toEqual({
      items: ['b1'],
      hasMore: true,
      nextCursor: expect.any(String),
    });
  });

  it('consulta con cursor y mapea página completa sin hasMore', async () => {
    const cursor = encodeBookingListCursor({
      startsAt: '2026-11-10T14:00:00.000Z',
      id: '00000000-0000-4000-8000-000000000088',
    });
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'b1',
        startsAt: new Date('2026-11-10T15:00:00.000Z'),
      },
    ]);
    const prisma = { booking: { findMany } } as unknown as Parameters<
      typeof findBookingListPage
    >[0];

    const page = await findBookingListPage(prisma, {
      and: [{ establishmentId: 'est-1' }],
      query: { cursor, limit: 50 },
      select: { id: true, startsAt: true },
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: expect.arrayContaining([
            { establishmentId: 'est-1' },
            expect.objectContaining({ OR: expect.any(Array) }),
          ]),
        },
      }),
    );
    expect(
      mapBookingListPage(page, (row) => row.id),
    ).toEqual({
      items: ['b1'],
      hasMore: false,
      nextCursor: null,
    });
  });
});