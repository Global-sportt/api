import { BookingStatus } from '@prisma/client';

export const CREDITS_DEFAULT_LIMIT = 50;
export const CREDITS_MAX_LIMIT = 100;
export const CREDITS_MAX_RANGE_DAYS = 366;

/** Reserva que puede generar una cuenta por cobrar. */
export const CREDIT_ELIGIBLE_BOOKING_STATUSES: readonly BookingStatus[] = [
  BookingStatus.confirmed,
  BookingStatus.checked_in,
  BookingStatus.completed,
  BookingStatus.no_show,
];
