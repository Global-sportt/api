import { Prisma } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import { decodeBookingListCursor } from './booking-list-cursor';
import {
  BOOKINGS_LIST_DEFAULT_LIMIT,
  BOOKINGS_LIST_MAX_LIMIT,
} from './bookings.constants';
import type { ListBookingsQueryDto } from './dto/list-bookings-query.dto';
import {
  sliceBookingListPage,
  type PaginatedBookingList,
} from './bookings-pagination';

export type BookingListRow = { id: string; startsAt: Date };

export function bookingListPageSize(limit?: number): number {
  return Math.min(limit ?? BOOKINGS_LIST_DEFAULT_LIMIT, BOOKINGS_LIST_MAX_LIMIT);
}

export function bookingListCursorWhere(
  cursor: string | undefined,
): Prisma.BookingWhereInput | null {
  if (!cursor) return null;
  const decoded = decodeBookingListCursor(cursor);
  const cursorStartsAt = new Date(decoded.startsAt);
  return {
    OR: [
      { startsAt: { gt: cursorStartsAt } },
      {
        AND: [{ startsAt: cursorStartsAt }, { id: { gt: decoded.id } }],
      },
    ],
  };
}

export function bookingListFilterClauses(
  query: ListBookingsQueryDto,
): Prisma.BookingWhereInput[] {
  return [
    ...(query.playerId ? [{ playerId: query.playerId }] : []),
    ...(query.status ? [{ status: query.status }] : []),
    ...(query.spaceId ? [{ spaceId: query.spaceId }] : []),
  ];
}

export async function findBookingListPage<
  TSelect extends Prisma.BookingSelect,
>(
  prisma: PrismaService,
  input: {
    and: Prisma.BookingWhereInput[];
    query: ListBookingsQueryDto;
    select: TSelect;
  },
): Promise<{
  rows: Prisma.BookingGetPayload<{ select: TSelect }>[];
  pageSize: number;
}> {
  const pageSize = bookingListPageSize(input.query.limit);
  const cursorWhere = bookingListCursorWhere(input.query.cursor);

  const rows = await prisma.booking.findMany({
    where: {
      AND: [
        ...input.and,
        ...bookingListFilterClauses(input.query),
        ...(cursorWhere ? [cursorWhere] : []),
      ],
    },
    select: input.select,
    orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    take: pageSize + 1,
  });

  return { rows, pageSize };
}

export function mapBookingListPage<TIn extends BookingListRow, TOut>(
  result: { rows: TIn[]; pageSize: number },
  mapRow: (row: TIn) => TOut,
): PaginatedBookingList<TOut> {
  const page = sliceBookingListPage(result.rows, result.pageSize);
  return {
    items: page.items.map(mapRow),
    nextCursor: page.nextCursor,
    hasMore: page.hasMore,
  };
}