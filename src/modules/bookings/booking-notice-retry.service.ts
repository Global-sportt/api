import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { BookingNoticeKind, BookingNoticeStatus } from '@prisma/client';
import { AppLogger } from '@/common/logging/app-logger.service';
import { PrismaService } from '@/prisma/prisma.service';
import {
  claimNoticeForDelivery,
  loadNoticeBooking,
  markNoticeTerminal,
  NOTICE_NO_RECIPIENTS,
  recordNoticeRetryFailure,
  resolveNoticeRecipients,
  writeNoticeFanout,
  type NoticeBooking,
  type NoticeRecipient,
} from './booking-notice-persistence';
import { NotificationOutboxService } from './notification-outbox.service';

/** Cada cuánto se reintentan los avisos `failed` vencidos. */
export const NOTICE_RETRY_INTERVAL_MS = 60_000;

const DEFAULT_RETRY_LIMIT = 50;

export interface NoticeRetrySummary {
  /** Aviso recuperado: entregas y push escritos en esta pasada. */
  recovered: number;
  /** Sigue `failed` con un `nextAttemptAt` futuro. */
  retried: number;
  /** Agotó los intentos: queda terminal. */
  failed: number;
  /** Otro proceso lo entregó primero, o no había destinatarios nuevos. */
  skipped: number;
}

type RetryOutcome = keyof NoticeRetrySummary;

/** Fila `failed` vencida, tal como la selecciona `retryDue`. */
interface DueNotice {
  id: string;
  bookingId: string;
  kind: BookingNoticeKind;
  attempts: number;
  establishmentId: string;
}

/**
 * Consumidor real de los avisos `failed`.
 *
 * Un aviso queda `failed` cuando el fan-out no pudo completarse (sin
 * destinatarios internos o un fallo de escritura del outbox). Esta clase es
 * quien lo recupera: respeta `nextAttemptAt`, reclama la fila con un
 * `UPDATE ... WHERE status = 'failed'` (así dos pasadas concurrentes no
 * duplican entregas ni pushes) y escribe aviso, entregas y outbox en la misma
 * transacción.
 */
@Injectable()
export class BookingNoticeRetryService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: AppLogger,
    private readonly outbox: NotificationOutboxService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.retryDue().catch((error: unknown) => {
        this.logger.error(error, 'BookingNoticeRetryService');
      });
    }, NOTICE_RETRY_INTERVAL_MS);

    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * Reintenta los avisos `failed` cuyo `nextAttemptAt` ya venció. Una fila sin
   * `nextAttemptAt` es terminal y no vuelve a intentarse.
   */
  async retryDue(
    now: Date = new Date(),
    limit: number = DEFAULT_RETRY_LIMIT,
  ): Promise<NoticeRetrySummary> {
    const due = await this.prisma.bookingNotice.findMany({
      where: {
        status: BookingNoticeStatus.failed,
        nextAttemptAt: { lte: now },
      },
      select: {
        id: true,
        bookingId: true,
        kind: true,
        attempts: true,
        establishmentId: true,
      },
      orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });

    const summary: NoticeRetrySummary = {
      recovered: 0,
      retried: 0,
      failed: 0,
      skipped: 0,
    };

    for (const notice of due) {
      const outcome = await this.retryOne(notice, now);
      summary[outcome] += 1;
    }

    return summary;
  }

  /** Nunca propaga: cada aviso se resuelve por separado. */
  private async retryOne(
    notice: DueNotice,
    now: Date,
  ): Promise<RetryOutcome> {
    try {
      const booking = await loadNoticeBooking(this.prisma, notice.bookingId);

      if (!booking) {
        // Sin reserva el aviso no tiene contenido recuperable: terminal.
        await markNoticeTerminal(this.prisma, notice, 'BOOKING_NOT_FOUND');
        return 'failed';
      }

      const recipients = await resolveNoticeRecipients(
        this.prisma,
        booking.establishmentId,
        booking.playerId,
        booking.establishment.notifyOwnerOnBooking,
      );

      if (recipients.length === 0) {
        return (await this.recordFailure(notice, NOTICE_NO_RECIPIENTS, now))
          ? 'failed'
          : 'retried';
      }

      if (!(await this.deliver(notice, booking, recipients))) return 'skipped';

      this.logRecovered(notice, recipients.length);

      return 'recovered';
    } catch (error) {
      const errorName = error instanceof Error ? error.name : 'UnknownError';
      const exhausted = await this.recordFailure(notice, errorName, now);

      this.logger.raw.error(
        {
          event: 'booking_notice.retry_failed',
          noticeId: notice.id,
          bookingId: notice.bookingId,
          kind: notice.kind,
          attempts: notice.attempts + 1,
          exhausted,
          failureReason: errorName,
        },
        'booking_notice_retry_failed',
      );

      return exhausted ? 'failed' : 'retried';
    }
  }

  /**
   * Reclamo y fan-out en una transacción: o queda entregado con sus entregas y
   * su push, o sigue `failed` para la próxima pasada. `false` significa que otro
   * proceso lo reclamó primero (nada que escribir).
   */
  private deliver(
    notice: Pick<DueNotice, 'id' | 'kind'>,
    booking: NoticeBooking,
    recipients: readonly NoticeRecipient[],
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await claimNoticeForDelivery(tx, notice.id);
      if (!claimed) return false;

      await writeNoticeFanout(
        tx,
        this.outbox,
        booking,
        notice.kind,
        notice.id,
        recipients,
      );
      return true;
    });
  }

  private logRecovered(
    notice: Pick<DueNotice, 'id' | 'bookingId' | 'kind' | 'attempts'>,
    recipients: number,
  ): void {
    this.logger.raw.info(
      {
        event: 'booking_notice.recovered',
        noticeId: notice.id,
        bookingId: notice.bookingId,
        kind: notice.kind,
        recipients,
        attempts: notice.attempts + 1,
      },
      'booking_notice_recovered',
    );
  }

  private async recordFailure(
    notice: { id: string; attempts: number },
    reason: string,
    now: Date,
  ): Promise<boolean> {
    try {
      return await recordNoticeRetryFailure(this.prisma, notice, reason, now);
    } catch {
      // El fallo original ya se registró; no hay nada más que hacer aquí.
      return false;
    }
  }
}
