/**
 * Monthly report selector.
 *
 * The month is a local calendar month in the establishment timezone. Only the
 * four-digit year and the two-digit month matter; the service validates the
 * value again even though the DTO already rejects malformed input.
 */
export const REPORT_MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

export const REPORT_MONTH_EXAMPLE = '2026-12';
