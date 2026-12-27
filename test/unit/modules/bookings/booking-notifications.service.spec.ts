import { PaymentMethod } from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import type { MailerService } from '@/modules/auth/services/mailer.service';
import {
  BookingNotificationsService,
  formatBookingAmount,
  formatBookingDateTime,
  maskPhoneSuffix,
} from '@/modules/bookings/booking-notifications.service';

const BOOKING_ID = '55555555-5555-4555-8555-555555555555';
const PLAYER_EMAIL = 'jugador@example.com';

function bookingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: BOOKING_ID,
    establishmentId: '33333333-3333-4333-8333-333333333333',
    publicCode: 'BK0123456789ABCDEF0123',
    paymentMethod: PaymentMethod.cash,
    startsAt: new Date('2026-12-01T14:30:00.000Z'),
    totalMinor: 25_000n,
    currency: 'COP',
    player: { email: PLAYER_EMAIL, profile: { phone: null } },
    space: { name: 'Cancha 1' },
    establishment: { name: 'Sede Norte', timezone: 'America/Bogota' },
    ...overrides,
  };
}

function buildService() {
  const prisma = {
    booking: {
      findUnique: jest.fn(),
      findFirst: jest.fn().mockResolvedValue({ lastPaymentLinkEmailAt: null }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const mailer = {
    sendBookingCreatedEmail: jest.fn().mockResolvedValue(undefined),
    sendBookingPaymentLinkEmail: jest.fn().mockResolvedValue(undefined),
    sendBookingCancelledEmail: jest.fn().mockResolvedValue(undefined),
  };
  const logger = {
    raw: { info: jest.fn(), error: jest.fn() },
    error: jest.fn(),
  };

  const service = new BookingNotificationsService(
    prisma as unknown as PrismaService,
    mailer as unknown as MailerService,
    logger as unknown as AppLogger,
  );

  return { service, prisma, mailer, logger };
}

describe('BookingNotificationsService', () => {
  describe('formatting', () => {
    it('renders the start in the establishment timezone, not UTC', () => {
      const startsAt = new Date('2026-12-01T14:30:00.000Z');

      expect(formatBookingDateTime(startsAt, 'America/Bogota')).toBe(
        'martes, 1 de diciembre de 2026, 09:30',
      );
      expect(formatBookingDateTime(startsAt, 'UTC')).toBe(
        'martes, 1 de diciembre de 2026, 14:30',
      );
    });

    it('enmascara el sufijo del teléfono para WhatsApp diferido', () => {
      expect(maskPhoneSuffix('+57 300 123 4567')).toBe('****4567');
      expect(maskPhoneSuffix('12')).toBe('****');
    });

    it('renders the amount using the currency minor units', () => {
      // COP has no minor unit in this locale: the stored 25_000 is $ 25.000.
      expect(formatBookingAmount(25_000n, 'COP')).toBe('$\u00a025.000');
      // USD has two digits: 123_456 minor units are US$ 1.234,56.
      expect(formatBookingAmount(123_456n, 'USD')).toBe('US$\u00a01.234,56');
    });
  });

  describe('notifyCreated', () => {
    it('sends the booking email with the display-ready details', async () => {
      const { service, prisma, mailer } = buildService();
      prisma.booking.findUnique.mockResolvedValue(bookingRow());

      await expect(service.notifyCreated(BOOKING_ID)).resolves.toBeUndefined();

      expect(prisma.booking.findUnique).toHaveBeenCalledWith({
        where: { id: BOOKING_ID },
        select: expect.objectContaining({
          publicCode: true,
          startsAt: true,
          totalMinor: true,
          currency: true,
        }),
      });
      expect(mailer.sendBookingCreatedEmail).toHaveBeenCalledWith(PLAYER_EMAIL, {
        publicCode: 'BK0123456789ABCDEF0123',
        establishmentName: 'Sede Norte',
        spaceName: 'Cancha 1',
        startsAt: 'martes, 1 de diciembre de 2026, 09:30',
        amount: '$\u00a025.000',
        address: null,
        cancellationPolicy: null,
      });
      expect(mailer.sendBookingPaymentLinkEmail).not.toHaveBeenCalled();
    });

    it('deliverPaymentLinkEmail llama al mailer con tarjeta', async () => {
      const { service, prisma, mailer } = buildService();
      prisma.booking.findUnique.mockResolvedValue(
        bookingRow({
          paymentMethod: PaymentMethod.card,
        }),
      );

      await expect(service.deliverPaymentLinkEmail(BOOKING_ID)).resolves.toBeUndefined();

      expect(mailer.sendBookingPaymentLinkEmail).toHaveBeenCalledWith(
        PLAYER_EMAIL,
        BOOKING_ID,
        expect.objectContaining({ publicCode: 'BK0123456789ABCDEF0123' }),
      );
    });

    it('envía correo con enlace de pago y registra WhatsApp pendiente si hay tarjeta', async () => {
      const { service, prisma, mailer, logger } = buildService();
      const cardRow = bookingRow({
        paymentMethod: PaymentMethod.card,
        player: {
          email: PLAYER_EMAIL,
          profile: { phone: '+573001234567' },
        },
      });
      prisma.booking.findUnique
        .mockResolvedValueOnce(cardRow)
        .mockResolvedValueOnce({
          establishmentId: cardRow.establishmentId,
          status: 'pending_payment',
          paymentMethod: PaymentMethod.card,
          expiresAt: null,
        })
        .mockResolvedValueOnce(cardRow);
      prisma.booking.findFirst.mockResolvedValue({ lastPaymentLinkEmailAt: null });

      await expect(service.notifyCreated(BOOKING_ID)).resolves.toBeUndefined();

      expect(mailer.sendBookingPaymentLinkEmail).toHaveBeenCalledWith(
        PLAYER_EMAIL,
        BOOKING_ID,
        expect.objectContaining({ publicCode: 'BK0123456789ABCDEF0123' }),
      );
      expect(mailer.sendBookingCreatedEmail).not.toHaveBeenCalled();
      expect(logger.raw.info).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'booking_payment_link_whatsapp_deferred',
          bookingId: BOOKING_ID,
          phoneSuffix: '****4567',
        }),
        'booking_payment_link_whatsapp_deferred',
      );
    });

    it('logs a missing booking and does not send anything', async () => {
      const { service, prisma, mailer, logger } = buildService();
      prisma.booking.findUnique.mockResolvedValue(null);

      await expect(service.notifyCreated(BOOKING_ID)).resolves.toBeUndefined();

      expect(mailer.sendBookingCreatedEmail).not.toHaveBeenCalled();
      expect(logger.raw.error).toHaveBeenCalledWith(
        {
          event: 'booking_notification_failed',
          bookingId: BOOKING_ID,
          notification: 'created',
          errorName: 'BookingNotFound',
        },
        'booking_notification_failed',
      );
    });
  });

  describe('deliverPaymentLinkEmail', () => {
    it('propaga cuando la reserva no existe', async () => {
      const { service, prisma } = buildService();
      prisma.booking.findUnique.mockResolvedValue(null);

      await expect(service.deliverPaymentLinkEmail(BOOKING_ID)).rejects.toThrow(
        'BookingNotFound',
      );
    });

    it('propaga cuando el método de pago no es tarjeta', async () => {
      const { service, prisma } = buildService();
      prisma.booking.findUnique.mockResolvedValue(
        bookingRow({ paymentMethod: PaymentMethod.cash }),
      );

      await expect(service.deliverPaymentLinkEmail(BOOKING_ID)).rejects.toThrow(
        'InvalidPaymentMethod',
      );
    });
  });

  describe('notifyPaymentReminder', () => {
    const EST_ID = '33333333-3333-4333-8333-333333333333';

    it('registra el payload con aislamiento por sede', async () => {
      const { service, prisma, logger } = buildService();
      prisma.booking.findFirst.mockResolvedValue({
        id: BOOKING_ID,
        publicCode: 'BK0123456789ABCDEF0123',
        playerId: '11111111-1111-4111-8111-111111111111',
        status: 'pending_payment',
        startsAt: new Date('2026-12-01T14:30:00.000Z'),
        totalMinor: 25_000n,
        currency: 'COP',
        space: { name: 'Cancha 1' },
        establishment: { name: 'Sede Norte', timezone: 'America/Bogota' },
      });

      await service.notifyPaymentReminder(EST_ID, BOOKING_ID, 'Paga ya');

      expect(prisma.booking.findFirst).toHaveBeenCalledWith({
        where: { id: BOOKING_ID, establishmentId: EST_ID },
        select: expect.any(Object),
      });
      expect(logger.raw.info).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'booking_payment_reminder_push',
          messageLength: 7,
        }),
        'booking_payment_reminder_push',
      );
    });

    it('propaga si la reserva no pertenece a la sede', async () => {
      const { service, prisma } = buildService();
      prisma.booking.findFirst.mockResolvedValue(null);

      await expect(
        service.notifyPaymentReminder(EST_ID, BOOKING_ID, 'Paga ya'),
      ).rejects.toThrow('BookingNotFound');
    });
  });

  describe('notifyCancelled', () => {
    it('sends the cancellation email to the booking player', async () => {
      const { service, prisma, mailer } = buildService();
      prisma.booking.findUnique.mockResolvedValue(bookingRow());

      await expect(
        service.notifyCancelled(BOOKING_ID),
      ).resolves.toBeUndefined();

      expect(mailer.sendBookingCancelledEmail).toHaveBeenCalledWith(
        PLAYER_EMAIL,
        expect.objectContaining({
          publicCode: 'BK0123456789ABCDEF0123',
          amount: '$\u00a025.000',
        }),
      );
      expect(mailer.sendBookingCreatedEmail).not.toHaveBeenCalled();
    });
  });

  describe('failure isolation', () => {
    it('logs a mailer failure and never propagates it', async () => {
      const { service, prisma, mailer, logger } = buildService();
      prisma.booking.findUnique.mockResolvedValue(bookingRow());
      mailer.sendBookingCancelledEmail.mockRejectedValue(
        new Error('SMTP no disponible'),
      );

      await expect(
        service.notifyCancelled(BOOKING_ID),
      ).resolves.toBeUndefined();

      // Only identifiers and the error class are logged, never the recipient
      // or the rendered content.
      expect(logger.raw.error).toHaveBeenCalledWith(
        {
          event: 'booking_notification_failed',
          bookingId: BOOKING_ID,
          notification: 'cancelled',
          errorName: 'Error',
        },
        'booking_notification_failed',
      );
    });

    it('logs a database failure and never propagates it', async () => {
      const { service, prisma, logger } = buildService();
      prisma.booking.findUnique.mockRejectedValue(
        new Error('connection lost'),
      );

      await expect(service.notifyCreated(BOOKING_ID)).resolves.toBeUndefined();

      expect(logger.raw.error).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'booking_notification_failed',
          bookingId: BOOKING_ID,
          notification: 'created',
          errorName: 'Error',
        }),
        'booking_notification_failed',
      );
    });
  });
});
