import type { Prisma } from '@prisma/client';
import type { BookingResponse } from './bookings.service';

/**
 * Columnas de una reserva en las respuestas de lista y detalle. Vive fuera del
 * servicio para que el alta (`BookingInsertService`) y las lecturas compartan
 * exactamente la misma proyección.
 */
export const bookingSelect = {
  id: true,
  publicCode: true,
  establishmentId: true,
  spaceId: true,
  playerId: true,
  createdByUserId: true,
  startsAt: true,
  endsAt: true,
  status: true,
  paymentMethod: true,
  totalMinor: true,
  discountCode: true,
  discountPercent: true,
  discountMinor: true,
  currency: true,
  idempotencyKey: true,
  requestHash: true,
  expiresAt: true,
  lastPaymentReminderAt: true,
  lastPaymentLinkEmailAt: true,
  createdAt: true,
  updatedAt: true,
  /// Bloque de partido que ocupa esta reserva (null si es una reserva normal).
  matchSchedule: { select: { id: true } },
} satisfies Prisma.BookingSelect;

export type BookingRow = Prisma.BookingGetPayload<{ select: typeof bookingSelect }>;

export function toBookingResponse(row: BookingRow): BookingResponse {
  return {
    id: row.id,
    publicCode: row.publicCode,
    establishmentId: row.establishmentId,
    spaceId: row.spaceId,
    playerId: row.playerId,
    createdByUserId: row.createdByUserId,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    status: row.status,
    paymentMethod: row.paymentMethod,
    totalMinor: row.totalMinor.toString(),
    discountCode: row.discountCode,
    discountPercent: row.discountPercent,
    discountMinor: row.discountMinor.toString(),
    currency: row.currency,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    lastPaymentReminderAt: row.lastPaymentReminderAt
      ? row.lastPaymentReminderAt.toISOString()
      : null,
    lastPaymentLinkEmailAt: row.lastPaymentLinkEmailAt
      ? row.lastPaymentLinkEmailAt.toISOString()
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
