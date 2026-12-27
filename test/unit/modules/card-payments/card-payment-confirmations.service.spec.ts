import { BookingStatus, CardPaymentStatus } from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type {
  BookingRemindersService,
} from '@/modules/bookings/booking-reminders.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  CardPaymentConfirmationsService,
} from '@/modules/card-payments/card-payment-confirmations.service';
import type {
  CardPaymentsService,
  ConfirmationResult,
} from '@/modules/card-payments/card-payments.service';
import { CONFIRMATION_BOOKING_ID, REFERENCE } from './mocks/card-payment-fixtures';


const BOOKING_ID = CONFIRMATION_BOOKING_ID;
const NOW = new Date('2026-12-13T12:00:00.000Z');

function result(overrides: Partial<ConfirmationResult> = {}): ConfirmationResult {
  return {
    reference: REFERENCE,
    paymentStatus: CardPaymentStatus.paid,
    bookingStatus: BookingStatus.confirmed,
    alreadyProcessed: false,
    ...overrides,
  };
}

function buildService(
  options: {
    confirmation?: ConfirmationResult;
    bookingId?: string | null;
    scheduleError?: Error;
  } = {},
) {
  const handleConfirmation = jest
    .fn()
    .mockResolvedValue(options.confirmation ?? result());
  const findUnique = jest.fn().mockResolvedValue(
    options.bookingId === null ? null : { bookingId: options.bookingId ?? BOOKING_ID },
  );
  const scheduleForBooking = options.scheduleError
    ? jest.fn().mockRejectedValue(options.scheduleError)
    : jest.fn().mockResolvedValue({ scheduled: 3, kinds: [] });

  const logger = {
    raw: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    error: jest.fn(),
  };

  return {
    service: new CardPaymentConfirmationsService(
      { handleConfirmation } as unknown as CardPaymentsService,
      { bookingPayment: { findUnique } } as unknown as PrismaService,
      { scheduleForBooking } as unknown as BookingRemindersService,
      logger as unknown as AppLogger,
    ),
    handleConfirmation,
    findUnique,
    scheduleForBooking,
    logger,
  };
}

describe('CardPaymentConfirmationsService', () => {
  it('programa los recordatorios de la reserva confirmada por la pasarela', async () => {
    const { service, scheduleForBooking, findUnique } = buildService();

    await expect(service.confirm({}, NOW)).resolves.toEqual(result());

    expect(findUnique).toHaveBeenCalledWith({
      where: { reference: REFERENCE },
      select: { bookingId: true },
    });
    expect(scheduleForBooking).toHaveBeenCalledWith(BOOKING_ID, NOW);
  });

  it('repara la programación en un reintento de la pasarela', async () => {
    // Programar es idempotente: un `alreadyProcessed` confirmado vuelve a
    // programar por si el primer intento falló después de asentar el pago.
    const { service, scheduleForBooking } = buildService({
      confirmation: result({ alreadyProcessed: true }),
    });

    await service.confirm({}, NOW);

    expect(scheduleForBooking).toHaveBeenCalledWith(BOOKING_ID, NOW);
  });

  it('no programa recordatorios si la reserva no quedó confirmada', async () => {
    for (const bookingStatus of [
      BookingStatus.expired,
      BookingStatus.cancelled,
      BookingStatus.pending_payment,
      null,
    ]) {
      const { service, scheduleForBooking } = buildService({
        confirmation: result({ bookingStatus }),
      });

      await service.confirm({}, NOW);

      expect(scheduleForBooking).not.toHaveBeenCalled();
    }
  });

  it('no rompe la confirmación si el pago no resuelve a una reserva', async () => {
    const { service, scheduleForBooking, logger } = buildService({
      bookingId: null,
    });

    await expect(service.confirm({}, NOW)).resolves.toEqual(result());

    expect(scheduleForBooking).not.toHaveBeenCalled();
    expect(logger.raw.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'booking_reminder.schedule_skipped',
        reason: 'PAYMENT_WITHOUT_BOOKING',
      }),
      'booking_reminder_schedule_skipped',
    );
  });

  it('un fallo al programar se registra y la respuesta sigue siendo 200', async () => {
    const { service, logger } = buildService({
      scheduleError: new Error('db caída'),
    });

    await expect(service.confirm({}, NOW)).resolves.toEqual(result());

    expect(logger.raw.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'booking_reminder.schedule_failed',
        bookingId: BOOKING_ID,
        origin: 'card_payment',
        errorName: 'Error',
      }),
      'booking_reminder_schedule_failed',
    );
  });
});
