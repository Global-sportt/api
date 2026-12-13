import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  BookingReminderKind,
  BookingReminderStatus,
  BookingStatus,
  Prisma,
} from '@prisma/client';
import { AppLogger } from '@/common/logging/app-logger.service';
import { PrismaService } from '@/prisma/prisma.service';
import { bookingReminderPushMessage } from './booking-push-payload';
import {
  NotificationOutboxService,
  retryDelayMs,
} from './notification-outbox.service';

/**
 * Recordatorios del cliente de la reserva: -3 h, -1 h y al inicio, medidos
 * sobre `startsAt` (el inicio ya está en la zona horaria de la sede).
 *
 * Nunca se envían a Administrador ni Dueño. Se omiten los recordatorios ya
 * pasados al programar y las reservas canceladas, denegadas o fuera de
 * `confirmed`/`checked_in`. `(bookingId, kind)` es único y el push usa
 * `dedupeKey`, así que el reconciliador puede correr cuantas veces haga falta
 * sin duplicar envíos.
 */
export const REMINDER_OFFSETS_MS: Readonly<Record<BookingReminderKind, number>> =
  {
    [BookingReminderKind.h3]: -3 * 60 * 60_000,
    [BookingReminderKind.h1]: -60 * 60_000,
    [BookingReminderKind.start]: 0,
  };

export const REMINDER_KINDS: readonly BookingReminderKind[] = [
  BookingReminderKind.h3,
  BookingReminderKind.h1,
  BookingReminderKind.start,
];

/** Ventana de gracia del recordatorio de inicio antes de descartarlo. */
export const START_REMINDER_GRACE_MS = 30 * 60_000;

/** Intentos antes de marcar el recordatorio como `failed`. */
export const MAX_REMINDER_ATTEMPTS = 5;

/** Cada cuánto se despachan los recordatorios vencidos. */
export const REMINDER_DISPATCH_INTERVAL_MS = 60_000;

const DEFAULT_DISPATCH_LIMIT = 50;

/** Estados de reserva que admiten recordatorio al cliente. */
const REMINDABLE_STATUSES = new Set<BookingStatus>([
  BookingStatus.confirmed,
  BookingStatus.checked_in,
]);

export interface ScheduleRemindersResult {
  scheduled: number;
  kinds: BookingReminderKind[];
}

export interface ReminderDispatchSummary {
  sent: number;
  skipped: number;
  retried: number;
  failed: number;
}

const dueReminderSelect = {
  id: true,
  establishmentId: true,
  bookingId: true,
  playerId: true,
  kind: true,
  scheduledAt: true,
  attempts: true,
  booking: {
    select: {
      id: true,
      publicCode: true,
      spaceId: true,
      playerId: true,
      status: true,
      startsAt: true,
      endsAt: true,
      totalMinor: true,
      currency: true,
      paymentMethod: true,
      space: { select: { name: true } },
      player: { select: { profile: { select: { displayName: true } } } },
      establishment: { select: { name: true, timezone: true } },
    },
  },
} as const;

type DueReminder = Prisma.BookingReminderGetPayload<{
  select: typeof dueReminderSelect;
}>;

@Injectable()
export class BookingRemindersService
  implements OnModuleInit, OnModuleDestroy
{
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: AppLogger,
    private readonly outbox: NotificationOutboxService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.dispatchDue().catch((error: unknown) => {
        this.logger.error(error, 'BookingRemindersService');
      });
    }, REMINDER_DISPATCH_INTERVAL_MS);

    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * Programa los tres recordatorios del cliente. Es idempotente
   * (`createMany ... skipDuplicates` sobre `(bookingId, kind)`) y omite los que
   * ya pasaron y las reservas que no admiten recordatorio.
   */
  async scheduleForBooking(
    bookingId: string,
    now: Date = new Date(),
  ): Promise<ScheduleRemindersResult> {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true,
        establishmentId: true,
        playerId: true,
        status: true,
        startsAt: true,
      },
    });

    if (!booking) return { scheduled: 0, kinds: [] };
    if (!REMINDABLE_STATUSES.has(booking.status)) {
      return { scheduled: 0, kinds: [] };
    }

    const due = REMINDER_KINDS.map((kind) => ({
      kind,
      scheduledAt: new Date(booking.startsAt.getTime() + REMINDER_OFFSETS_MS[kind]),
    })).filter((reminder) => reminder.scheduledAt.getTime() > now.getTime());

    if (due.length === 0) return { scheduled: 0, kinds: [] };

    await this.prisma.bookingReminder.createMany({
      data: due.map((reminder) => ({
        establishmentId: booking.establishmentId,
        bookingId: booking.id,
        playerId: booking.playerId,
        kind: reminder.kind,
        scheduledAt: reminder.scheduledAt,
      })),
      skipDuplicates: true,
    });

    this.logger.raw.info(
      {
        event: 'booking_reminder.scheduled',
        bookingId: booking.id,
        kinds: due.map((reminder) => reminder.kind),
      },
      'booking_reminder_scheduled',
    );

    return { scheduled: due.length, kinds: due.map((reminder) => reminder.kind) };
  }

  /**
   * Despacha los recordatorios vencidos. Los que ya no aplican (reserva
   * cancelada/denegada o recordatorio pasado) se marcan `skipped` sin enviar.
   * Un fallo del outbox se reintenta con backoff y sin duplicados.
   */
  async dispatchDue(
    now: Date = new Date(),
    limit: number = DEFAULT_DISPATCH_LIMIT,
  ): Promise<ReminderDispatchSummary> {
    const rows = await this.prisma.bookingReminder.findMany({
      where: {
        status: BookingReminderStatus.pending,
        scheduledAt: { lte: now },
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      select: dueReminderSelect,
      orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });

    const summary: ReminderDispatchSummary = {
      sent: 0,
      skipped: 0,
      retried: 0,
      failed: 0,
    };

    for (const row of rows) {
      const reason = skipReason(row, now);

      if (reason) {
        await this.markSkipped(row.id, reason);
        summary.skipped += 1;
        continue;
      }

      try {
        await this.deliverReminder(row, now);
        summary.sent += 1;
      } catch (error) {
        const exhausted = await this.recordDispatchFailure(row, error, now);
        if (exhausted) summary.failed += 1;
        else summary.retried += 1;
      }
    }

    return summary;
  }

  /**
   * Encola el push y marca el recordatorio como enviado. El contenido ya está
   * persistido en el outbox, así que el recordatorio queda enviado aunque el
   * transporte lo reintente después.
   */
  private async deliverReminder(row: DueReminder, now: Date): Promise<void> {
    await this.outbox.enqueue(this.prisma, {
      establishmentId: row.establishmentId,
      kind: 'booking_reminder',
      dedupeKey: `booking_reminder:${row.id}`,
      recipientUserId: row.playerId,
      message: bookingReminderPushMessage(row.booking, row.kind),
    });

    await this.prisma.bookingReminder.updateMany({
      where: { id: row.id, status: BookingReminderStatus.pending },
      data: {
        status: BookingReminderStatus.sent,
        attempts: { increment: 1 },
        sentAt: now,
        failureReason: null,
        nextAttemptAt: null,
      },
    });
  }

  /**
   * Registra el fallo del envío con backoff. Devuelve `true` cuando se
   * agotaron los intentos y la fila queda `failed`.
   */
  private async recordDispatchFailure(
    row: DueReminder,
    error: unknown,
    now: Date,
  ): Promise<boolean> {
    const attempts = row.attempts + 1;
    const exhausted = attempts >= MAX_REMINDER_ATTEMPTS;
    const failureReason = error instanceof Error ? error.name : 'UnknownError';

    await this.prisma.bookingReminder.updateMany({
      where: { id: row.id, status: BookingReminderStatus.pending },
      data: {
        status: exhausted
          ? BookingReminderStatus.failed
          : BookingReminderStatus.pending,
        attempts,
        failureReason,
        nextAttemptAt: exhausted
          ? null
          : new Date(now.getTime() + retryDelayMs(attempts)),
      },
    });

    return exhausted;
  }

  private async markSkipped(
    reminderId: string,
    reason: string,
  ): Promise<void> {
    await this.prisma.bookingReminder.updateMany({
      where: { id: reminderId, status: BookingReminderStatus.pending },
      data: { status: BookingReminderStatus.skipped, failureReason: reason },
    });

    this.logger.raw.info(
      {
        event: 'booking_reminder.skipped',
        reminderId,
        reason,
      },
      'booking_reminder_skipped',
    );
  }
}

/**
 * Motivo para no enviar el recordatorio, o `null` si aplica.
 *
 * - Reserva cancelada, denegada, expirada o aún en hold: no aplica.
 * - Recordatorio -3 h / -1 h cuyo inicio ya pasó: no aplica.
 * - Recordatorio de inicio fuera de la ventana de gracia: no aplica.
 */
function skipReason(row: DueReminder, now: Date): string | null {
  if (!REMINDABLE_STATUSES.has(row.booking.status)) {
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
