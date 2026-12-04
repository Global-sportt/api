import { Injectable } from '@nestjs/common';
import { BookingStatus, PaymentMethod } from '@prisma/client';
import { AppLogger } from '@/common/logging/app-logger.service';
import { maskPhoneSuffix } from '@/common/privacy/mask-phone';
import { PrismaService } from '@/prisma/prisma.service';
import {
  BookingEmailDetails,
  MailerService,
} from '@/modules/auth/services/mailer.service';
import {
  claimPaymentLinkEmailCooldown,
  revertBookingTimestampClaim,
} from './payment-channel.helpers';

export type BookingNotificationEvent = 'created' | 'cancelled';

const paymentReminderSelect = {
  id: true,
  publicCode: true,
  playerId: true,
  status: true,
  startsAt: true,
  endsAt: true,
  totalMinor: true,
  currency: true,
  space: { select: { name: true } },
  establishment: { select: { name: true, timezone: true } },
} as const;

const bookingNotificationSelect = {
  id: true,
  publicCode: true,
  paymentMethod: true,
  startsAt: true,
  totalMinor: true,
  currency: true,
  player: {
    select: {
      email: true,
      profile: { select: { phone: true } },
    },
  },
  space: { select: { name: true } },
  establishment: { select: { name: true, timezone: true } },
} as const;

/**
 * Sends transactional booking emails after the booking transaction commits.
 * A delivery failure is logged as `booking_notification_failed` and never
 * propagates: the booking is already persisted and must stay valid.
 */
@Injectable()
export class BookingNotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: MailerService,
    private readonly logger: AppLogger,
  ) {}

  async notifyCreated(bookingId: string): Promise<void> {
    await this.notify(bookingId, 'created');
  }

  /** Correo con enlace de pago; propaga fallos de entrega (p. ej. reenvío tenant). */
  async deliverPaymentLinkEmail(bookingId: string): Promise<void> {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: bookingNotificationSelect,
    });

    if (!booking) {
      throw new Error('BookingNotFound');
    }

    if (booking.paymentMethod !== PaymentMethod.card) {
      throw new Error('InvalidPaymentMethod');
    }

    const details = toBookingEmailDetails(booking);
    await this.mailer.sendBookingPaymentLinkEmail(
      booking.player.email,
      booking.id,
      details,
    );
    this.logWhatsAppPaymentLinkDeferred(
      booking.id,
      booking.player.profile?.phone,
    );
  }

  /** Correo con enlace de pago público; errores se registran y no se propagan. */
  async sendPaymentLinkEmail(bookingId: string): Promise<void> {
    const snapshot = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: {
        establishmentId: true,
        status: true,
        paymentMethod: true,
        expiresAt: true,
      },
    });
    if (
      !snapshot ||
      snapshot.status !== BookingStatus.pending_payment ||
      snapshot.paymentMethod !== PaymentMethod.card
    ) {
      return;
    }
    if (
      snapshot.expiresAt !== null &&
      snapshot.expiresAt.getTime() <= Date.now()
    ) {
      return;
    }

    const claim = await claimPaymentLinkEmailCooldown(
      this.prisma,
      bookingId,
      snapshot.establishmentId,
    );
    if (!claim.claimed) {
      return;
    }

    try {
      await this.deliverPaymentLinkEmail(bookingId);
    } catch (error) {
      await revertBookingTimestampClaim(
        this.prisma,
        bookingId,
        snapshot.establishmentId,
        'lastPaymentLinkEmailAt',
        claim.claimedAt,
        claim.previousAt,
      );
      this.logFailure(
        bookingId,
        'created',
        error instanceof Error ? error.name : 'UnknownError',
      );
    }
  }

  async notifyCancelled(bookingId: string): Promise<void> {
    await this.notify(bookingId, 'cancelled');
  }

  /**
   * Handoff del recordatorio push al conector móvil. Hoy persiste el payload en
   * el log estructurado `booking_payment_reminder_push`; el llamador debe
   * revertir el cooldown si esta entrega falla.
   */
  async notifyPaymentReminder(
    establishmentId: string,
    bookingId: string,
    message: string,
  ): Promise<void> {
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, establishmentId },
      select: paymentReminderSelect,
    });

    if (!booking) {
      throw new Error('BookingNotFound');
    }

    if (booking.status !== BookingStatus.pending_payment) {
      throw new Error('InvalidBookingState');
    }

    const startsAt = formatBookingDateTime(
      booking.startsAt,
      booking.establishment.timezone,
    );
    const amount = formatBookingAmount(booking.totalMinor, booking.currency);

    this.logger.raw.info(
      {
        event: 'booking_payment_reminder_push',
        bookingId: booking.id,
        publicCode: booking.publicCode,
        playerIdSuffix: booking.playerId.slice(-8),
        establishmentName: booking.establishment.name,
        spaceName: booking.space.name,
        startsAt,
        amount,
        messageLength: message.length,
      },
      'booking_payment_reminder_push',
    );
  }

  private async notify(
    bookingId: string,
    event: BookingNotificationEvent,
  ): Promise<void> {
    try {
      const booking = await this.prisma.booking.findUnique({
        where: { id: bookingId },
        select: bookingNotificationSelect,
      });

      if (!booking) {
        this.logFailure(bookingId, event, 'BookingNotFound');
        return;
      }

      const details = toBookingEmailDetails(booking);

      if (event === 'created') {
        if (booking.paymentMethod === PaymentMethod.card) {
          await this.sendPaymentLinkEmail(bookingId);
        } else {
          await this.mailer.sendBookingCreatedEmail(
            booking.player.email,
            details,
          );
        }
        return;
      }

      await this.mailer.sendBookingCancelledEmail(
        booking.player.email,
        details,
      );
    } catch (error) {
      this.logFailure(
        bookingId,
        event,
        error instanceof Error ? error.name : 'UnknownError',
      );
    }
  }

  /** WhatsApp se integrará después; hoy solo dejamos trazabilidad cuando hay teléfono. */
  private logWhatsAppPaymentLinkDeferred(
    bookingId: string,
    phone: string | null | undefined,
  ): void {
    const trimmed = phone?.trim();
    if (!trimmed) return;

    this.logger.raw.info(
      {
        event: 'booking_payment_link_whatsapp_deferred',
        bookingId,
        phoneSuffix: maskPhoneSuffix(trimmed),
      },
      'booking_payment_link_whatsapp_deferred',
    );
  }

  /** Logs identifiers and the error class only; never recipient or content. */
  private logFailure(
    bookingId: string,
    event: BookingNotificationEvent,
    errorName: string,
  ): void {
    this.logger.raw.error(
      {
        event: 'booking_notification_failed',
        bookingId,
        notification: event,
        errorName,
      },
      'booking_notification_failed',
    );
  }
}

function toBookingEmailDetails(booking: {
  publicCode: string;
  startsAt: Date;
  totalMinor: bigint;
  currency: string;
  player: { email: string };
  space: { name: string };
  establishment: { name: string; timezone: string };
}): BookingEmailDetails {
  return {
    publicCode: booking.publicCode,
    establishmentName: booking.establishment.name,
    spaceName: booking.space.name,
    startsAt: formatBookingDateTime(
      booking.startsAt,
      booking.establishment.timezone,
    ),
    amount: formatBookingAmount(booking.totalMinor, booking.currency),
    // The current establishment model has no address or cancellation-policy
    // columns; the mailer omits both rows until those fields exist.
    address: null,
    cancellationPolicy: null,
  };
}

export function formatBookingDateTime(
  startsAt: Date,
  timezone: string,
): string {
  return new Intl.DateTimeFormat('es-CO', {
    timeZone: timezone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(startsAt);
}

export { maskPhoneSuffix } from '@/common/privacy/mask-phone';

export function formatBookingAmount(
  totalMinor: bigint,
  currency: string,
): string {
  const fractionDigits =
    new Intl.NumberFormat('es-CO', { style: 'currency', currency })
      .resolvedOptions()
      .maximumFractionDigits ?? 2;

  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency,
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(Number(totalMinor) / 10 ** fractionDigits);
}
