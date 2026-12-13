/**
 * Page size for the establishment customer list.
 *
 * The ranking is ordered by booking count, accumulated value and last booking
 * (all excluding cancelled bookings); `limit` keeps the response bounded so an
 * owner summary never loads every customer of a large venue.
 */
export const CUSTOMERS_DEFAULT_LIMIT = 50;
export const CUSTOMERS_MAX_LIMIT = 100;
