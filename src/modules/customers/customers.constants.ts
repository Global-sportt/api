/**
 * Page size for the establishment customer list.
 *
 * The ranking task (CU-17tj301jmkj) will replace the id ordering with a
 * booking-count ranking; until then the only pagination is a bounded `limit`
 * so an owner summary never loads every customer of a large venue.
 */
export const CUSTOMERS_DEFAULT_LIMIT = 50;
export const CUSTOMERS_MAX_LIMIT = 100;
