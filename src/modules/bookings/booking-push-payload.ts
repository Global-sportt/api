import { BookingNoticeKind, PaymentMethod } from '@prisma/client';
import { formatBookingAmount, formatBookingDateTime } from './booking-notifications.service';
import type { PushMessage } from './notification-outbox.service';

/**
 * Contenido único de push para los avisos de reserva.
 *
 * Crear y cancelar comparten **el mismo contenido**: cancha, horario en la zona
 * de la sede, cliente, pago original y enlace a la reserva. Solo cambia el
 * hecho (`event`) y el texto del título.
 */
export interface BookingPushBooking {
  id: string;
  publicCode: string;
  spaceId: string;
  playerId: string;
  startsAt: Date;
  endsAt: Date;
  totalMinor: bigint;
  currency: string;
  paymentMethod: PaymentMethod;
  space: { name: string };
  player: { profile: { displayName: string | null } | null };
  establishment: { name: string; timezone: string };
}

export const BOOKING_PUSH_EVENTS = {
  created: 'reserva.creada',
  cancelled: 'reserva.cancelada',
  reminder: 'reserva.recordatorio',
} as const;

export const BOOKING_PUSH_TITLES: Record<BookingNoticeKind, string> = {
  created: 'Reserva creada',
  cancelled: 'Reserva cancelada',
};

const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  cash: 'Efectivo',
  transfer: 'Transferencia',
  card: 'Tarjeta',
};

const REMINDER_TITLES: Record<string, string> = {
  h3: 'Tu reserva empieza en 3 horas',
  h1: 'Tu reserva empieza en 1 hora',
  start: 'Tu reserva empieza ahora',
};

/** Enlace a la reserva que comparten aviso persistente y push. */
export function bookingUrl(bookingId: string): string {
  return `/reservas/${bookingId}`;
}

/** `data` del push: idéntico para `created` y `cancelled`. */
export function bookingPushData(
  booking: BookingPushBooking,
  event: string,
): Record<string, unknown> {
  return {
    event,
    bookingId: booking.id,
    publicCode: booking.publicCode,
    space: { id: booking.spaceId, name: booking.space.name },
    schedule: {
      startsAt: booking.startsAt.toISOString(),
      endsAt: booking.endsAt.toISOString(),
      startsAtLocal: formatBookingDateTime(
        booking.startsAt,
        booking.establishment.timezone,
      ),
      endsAtLocal: formatBookingDateTime(
        booking.endsAt,
        booking.establishment.timezone,
      ),
      timezone: booking.establishment.timezone,
    },
    client: {
      id: booking.playerId,
      displayName: booking.player.profile?.displayName ?? null,
    },
    payment: {
      method: booking.paymentMethod,
      totalMinor: booking.totalMinor.toString(),
      currency: booking.currency,
      amount: formatBookingAmount(booking.totalMinor, booking.currency),
    },
    url: bookingUrl(booking.id),
  };
}

export function bookingNoticePushMessage(
  booking: BookingPushBooking,
  kind: BookingNoticeKind,
): PushMessage {
  const data = bookingPushData(booking, BOOKING_PUSH_EVENTS[kind]);

  return {
    title: BOOKING_PUSH_TITLES[kind],
    body: pushBody(booking),
    data,
  };
}

export function bookingReminderPushMessage(
  booking: BookingPushBooking,
  reminder: 'h3' | 'h1' | 'start',
): PushMessage {
  const data = {
    ...bookingPushData(booking, BOOKING_PUSH_EVENTS.reminder),
    reminder,
  };

  return {
    title: REMINDER_TITLES[reminder] ?? 'Recordatorio de reserva',
    body: pushBody(booking),
    data,
  };
}

/** Cancha · horario local · cliente · pago original. */
function pushBody(booking: BookingPushBooking): string {
  const parts = [
    booking.space.name,
    formatBookingDateTime(booking.startsAt, booking.establishment.timezone),
    booking.player.profile?.displayName ?? 'Cliente',
    `${PAYMENT_LABELS[booking.paymentMethod] ?? booking.paymentMethod} ${formatBookingAmount(
      booking.totalMinor,
      booking.currency,
    )}`,
  ];

  return parts.join(' · ');
}
