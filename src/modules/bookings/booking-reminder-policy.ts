import { BookingReminderKind, BookingStatus } from '@prisma/client';

/**
 * Regla única de vigencia de un recordatorio de reserva.
 *
 * La usan los dos puntos donde se decide si el recordatorio puede salir: al
 * despachar el recordatorio (antes de encolar el push) y al entregar el push
 * del outbox (también en cada reintento). Compartirla evita que la entrega
 * acepte un recordatorio que la programación ya habría descartado.
 */

/** Ventana de gracia del recordatorio de inicio antes de descartarlo. */
export const START_REMINDER_GRACE_MS = 30 * 60_000;

/** Estados de reserva que admiten recordatorio al cliente. */
const REMINDABLE_STATUSES = new Set<BookingStatus>([
  BookingStatus.confirmed,
  BookingStatus.checked_in,
]);

/** ¿La reserva admite recordatorio al cliente en este estado? */
export function isRemindableStatus(status: BookingStatus): boolean {
  return REMINDABLE_STATUSES.has(status);
}

/** Datos mínimos para decidir si un recordatorio sigue vigente. */
export interface ReminderVigency {
  kind: BookingReminderKind;
  booking: { status: BookingStatus; startsAt: Date };
}

/**
 * Motivo para no enviar el recordatorio, o `null` si aplica.
 *
 * - Reserva cancelada, denegada, expirada o aún en hold: no aplica.
 * - Recordatorio -3 h / -1 h cuyo inicio ya pasó: no aplica.
 * - Recordatorio de inicio fuera de la ventana de gracia: no aplica.
 */
export function reminderSkipReason(
  row: ReminderVigency,
  now: Date,
): string | null {
  if (!isRemindableStatus(row.booking.status)) {
    return `BOOKING_${row.booking.status.toUpperCase()}`;
  }

  const startsAt = row.booking.startsAt.getTime();

  if (row.kind !== BookingReminderKind.start && startsAt <= now.getTime()) {
    return 'REMINDER_IN_PAST';
  }

  if (
    row.kind === BookingReminderKind.start &&
    now.getTime() > startsAt + START_REMINDER_GRACE_MS
  ) {
    return 'REMINDER_IN_PAST';
  }

  return null;
}
