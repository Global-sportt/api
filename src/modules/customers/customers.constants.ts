/**
 * Page size for the establishment customer list.
 *
 * The list is a booking-count ranking (CU-17tj301jmkj), so `limit` is the
 * size of the top-N page: it keeps the highest-ranked customers and avoids
 * loading every customer of a large venue.
 */
export const CUSTOMERS_DEFAULT_LIMIT = 50;
export const CUSTOMERS_MAX_LIMIT = 100;
