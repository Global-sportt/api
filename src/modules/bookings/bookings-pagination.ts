import {
  encodeBookingListCursor,
  type BookingListCursor,
} from './booking-list-cursor';
export interface PaginatedBookingList<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

type BookingRowForCursor = {
  id: string;
  startsAt: Date;
};

export function sliceBookingListPage<T extends BookingRowForCursor>(
  rows: T[],
  pageSize: number,
): { items: T[]; hasMore: boolean; nextCursor: string | null } {
  const hasMore = rows.length > pageSize;
  const items = hasMore ? rows.slice(0, pageSize) : rows;
  const last = items.at(-1);
  const nextCursor =
    hasMore && last
      ? encodeBookingListCursor({
          startsAt: last.startsAt.toISOString(),
          id: last.id,
        } satisfies BookingListCursor)
      : null;
  return { items, hasMore, nextCursor };
}

export function emptyBookingListPage<T>(): PaginatedBookingList<T> {
  return { items: [], nextCursor: null, hasMore: false };
}