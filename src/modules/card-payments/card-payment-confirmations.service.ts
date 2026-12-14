import { Injectable } from '@nestjs/common';
import { BookingStatus } from '@prisma/client';
import { AppLogger } from '@/common/logging/app-logger.service';
import { BookingRemindersService } from '@/modules/bookings/booking-reminders.service';
import { PrismaService } from '@/prisma/prisma.service';
import {
  CardPaymentsService,
  type ConfirmationResult,
} from './card-payments.service';

/**
 * Confirmación firmada de la pasarela más los recordatorios del cliente.
 *
 * `CardPaymentsService` confirma la reserva dentro de la transacción del pago,
 * igual que la aprobación desde el aviso, pero ese módulo no programa
 * recordatorios: una reserva pagada con tarjeta existía sin los avisos de
 * -3 h / -1 h / inicio. Este servicio completa el hecho después de que el pago
 * quedó conciliado.
 *
 * Dos detalles deliberados:
 *   - Programar es idempotente (`(bookingId, kind)` único + `skipDuplicates`),
 *     así que un reintento de la pasarela no duplica recordatorios y sí repara
 *     un hueco dejado por un fallo anterior. Por eso también se programa en el
 *     reintento (`alreadyProcessed`), no solo en la primera confirmación.
 *   - Es best-effort: la pasarela ya cobró y el pago está asentado. Un fallo al
 *     programar se registra y la respuesta sigue siendo 200; devolver 5xx haría
 *     que la pasarela reintentara un cobro ya resuelto.
 */
@Injectable()
export class CardPaymentConfirmationsService {
  constructor(
    private readonly payments: CardPaymentsService,
    private readonly prisma: PrismaService,
    private readonly reminders: BookingRemindersService,
    private readonly logger: AppLogger,
  ) {}

  /**
   * Procesa la confirmación y, si la reserva quedó `confirmed`, programa sus
   * recordatorios. Devuelve la misma forma que `handleConfirmation` para que el
   * webhook no cambie de contrato.
   *
   * El reloj viaja sin resolver (`() => Date`): el pago lo lee dentro de su
   * transacción, con la reserva ya bloqueada, para no medir el hold con la hora
   * de la petición. Un `Date` se conserva por compatibilidad y se envuelve.
   */
  async confirm(
    payload: Record<string, unknown>,
    now: Date | (() => Date) = () => new Date(),
  ): Promise<ConfirmationResult> {
    const result = await this.payments.handleConfirmation(payload, now);

    if (result.bookingStatus !== BookingStatus.confirmed) return result;

    // `ConfirmationResult` identifica el pago por referencia; la reserva se
    // resuelve desde el pago que se acaba de asentar en la transacción.
    const payment = await this.prisma.bookingPayment.findUnique({
      where: { reference: result.reference },
      select: { bookingId: true },
    });

    if (!payment) {
      this.logger.raw.warn(
        {
          event: 'booking_reminder.schedule_skipped',
          reason: 'PAYMENT_WITHOUT_BOOKING',
          reference: result.reference,
        },
        'booking_reminder_schedule_skipped',
      );
      return result;
    }

    try {
      await this.reminders.scheduleForBooking(
        payment.bookingId,
        typeof now === 'function' ? now() : now,
      );
    } catch (error) {
      this.logger.raw.error(
        {
          event: 'booking_reminder.schedule_failed',
          bookingId: payment.bookingId,
          origin: 'card_payment',
          errorName: error instanceof Error ? error.name : 'UnknownError',
        },
        'booking_reminder_schedule_failed',
      );
    }

    return result;
  }
}
