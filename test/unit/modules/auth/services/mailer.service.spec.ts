jest.mock('nodemailer', () => ({
  __esModule: true,
  default: { createTransport: jest.fn() },
}));

import nodemailer from 'nodemailer';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService } from '@/config/app-config.service';
import { AppError } from '@/common/errors/app-error';
import {
  MailerService,
  type BookingEmailDetails,
} from '@/modules/auth/services/mailer.service';

const createTransport = nodemailer.createTransport as unknown as jest.Mock;

const details: BookingEmailDetails = {
  publicCode: 'BK0123456789ABCDEF0123',
  establishmentName: 'Sede Norte',
  spaceName: 'Cancha 1',
  startsAt: 'martes, 1 de diciembre de 2026, 09:30',
  amount: '$\u00a025.000',
};

function buildMailer(envOverrides: Record<string, string | undefined> = {}) {
  const sendMail = jest.fn().mockResolvedValue(undefined);
  createTransport.mockReturnValue({ sendMail });

  const config = {
    smtp: {
      host: 'smtp.test',
      port: 587,
      secure: false,
      from: 'no-reply@example.com',
    },
    env: {
      MAIL_FROM: 'no-reply@example.com',
      WEB_APP_URL: 'http://localhost:5173',
      MAIL_LOGO_URL: undefined,
      MAIL_HERO_URL: undefined,
      ...envOverrides,
    },
    isProduction: false,
  };
  const logger = {
    raw: { info: jest.fn(), error: jest.fn() },
    error: jest.fn(),
  };

  const service = new MailerService(
    config as unknown as AppConfigService,
    logger as unknown as AppLogger,
  );

  return { service, sendMail, logger };
}

function buildMailerWithoutTransport(isProduction = false) {
  const config = {
    smtp: null,
    env: {
      MAIL_FROM: 'no-reply@example.com',
      WEB_APP_URL: 'http://localhost:5173',
    },
    isProduction,
  };
  const logger = {
    raw: { info: jest.fn(), error: jest.fn() },
    error: jest.fn(),
  };

  const service = new MailerService(
    config as unknown as AppConfigService,
    logger as unknown as AppLogger,
  );

  return { service, logger };
}

function sentMessage(sendMail: jest.Mock): {
  text: string;
  html: string;
  subject: string;
  attachments?: Array<{ cid: string; contentDisposition: string }>;
} {
  expect(sendMail).toHaveBeenCalledTimes(1);
  return sendMail.mock.calls[0][0] as {
    text: string;
    html: string;
    subject: string;
    attachments?: Array<{ cid: string; contentDisposition: string }>;
  };
}

describe('MailerService booking emails', () => {
  beforeEach(() => {
    createTransport.mockReset();
  });

  it('incluye el enlace de pago público en reservas con tarjeta', async () => {
    const { service, sendMail } = buildMailer();
    const bookingId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

    await service.sendBookingPaymentLinkEmail(
      'jugador@example.com',
      bookingId,
      details,
    );

    const message = sentMessage(sendMail);
    expect(message.subject).toBe(
      'Completa el pago de tu reserva · BK0123456789ABCDEF0123',
    );
    expect(message.text).toContain(
      `http://localhost:5173/pagar/reserva/${encodeURIComponent(bookingId)}`,
    );
    expect(message.html).toContain('Pagar reserva');
    expect(message.html).toContain(encodeURIComponent(bookingId));
    // El enlace de pago va una sola vez por cuerpo: ya existía y no se duplica.
    expect(message.text.match(/\/pagar\/reserva\//g)).toHaveLength(1);
    expect(message.text).toContain(
      '¿Tienes dudas? Consulta las preguntas frecuentes: http://localhost:5173/faq',
    );
    expect(message.html.match(/\/pagar\/reserva\//g)).toHaveLength(2);
    expect(message.html.match(/href="http:\/\/localhost:5173\/faq"/g)).toHaveLength(1);
  });

  it('usa PORTAL_PUBLIC_URL como base de la FAQ y del pago cuando está configurada', async () => {
    const { service, sendMail } = buildMailer({
      PORTAL_PUBLIC_URL: 'https://globalsport.com',
    });
    const bookingId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

    await service.sendBookingPaymentLinkEmail(
      'jugador@example.com',
      bookingId,
      details,
    );

    const message = sentMessage(sendMail);
    expect(message.text).toContain(
      `https://globalsport.com/pagar/reserva/${bookingId}`,
    );
    expect(message.text).toContain(
      '¿Tienes dudas? Consulta las preguntas frecuentes: https://globalsport.com/faq',
    );
    expect(message.text).not.toContain('localhost:5173');
  });

  it('omite el enlace de pago cuando el id no es un UUID de reserva', async () => {
    const { service, sendMail } = buildMailer();

    await service.sendBookingPaymentLinkEmail(
      'jugador@example.com',
      '../../panel/configuracion',
      details,
    );

    const message = sentMessage(sendMail);
    expect(message.text).not.toContain('pagar/reserva');
    expect(message.text).not.toContain('panel/configuracion');
    expect(message.text).toContain(
      'Completa el pago desde el portal del establecimiento.',
    );
    expect(message.html).not.toContain('Pagar reserva');
    // La FAQ sigue siendo un enlace informativo válido.
    expect(message.html).toContain('href="http://localhost:5173/faq"');
  });

  it('includes the address and cancellation policy rows when present', async () => {
    const { service, sendMail } = buildMailer();

    await service.sendBookingCreatedEmail('jugador@example.com', {
      ...details,
      address: 'Calle 12 #34-56',
      cancellationPolicy: 'Cancelación gratuita hasta 24 horas antes.',
    });

    const message = sentMessage(sendMail);
    expect(message.subject).toBe('Reserva confirmada · BK0123456789ABCDEF0123');
    expect(message.text).toContain('Dirección: Calle 12 #34-56');
    expect(message.text).toContain(
      'Política de cancelación: Cancelación gratuita hasta 24 horas antes.',
    );
    expect(message.html).toContain('Dirección');
    expect(message.html).toContain('Calle 12 #34-56');
    expect(message.html).toContain('Política de cancelación');
    // La reserva sin pago pendiente no lleva enlace de pago, pero sí la FAQ.
    expect(message.text).not.toContain('pagar/reserva');
    expect(message.text.match(/preguntas frecuentes/g)).toHaveLength(1);
    expect(message.html.match(/href="http:\/\/localhost:5173\/faq"/g)).toHaveLength(1);
  });

  it('omits both rows when the fields are null, undefined or blank', async () => {
    const { service, sendMail } = buildMailer();

    await service.sendBookingCreatedEmail('jugador@example.com', {
      ...details,
      address: null,
      cancellationPolicy: '   ',
    });

    const message = sentMessage(sendMail);
    expect(message.text).not.toContain('Dirección');
    expect(message.text).not.toContain('Política de cancelación');
    expect(message.html).not.toContain('Dirección');
    expect(message.html).not.toContain('Política de cancelación');
    // The core rows are always present.
    expect(message.text).toContain('Código: BK0123456789ABCDEF0123');
    expect(message.text).toContain('Valor: $\u00a025.000');
  });

  it('escapes HTML in the address and policy values', async () => {
    const { service, sendMail } = buildMailer();

    await service.sendBookingCancelledEmail('jugador@example.com', {
      ...details,
      address: '<script>alert(1)</script>',
      cancellationPolicy: 'Sin reembolso & sin cambios',
    });

    const message = sentMessage(sendMail);
    expect(message.subject).toBe('Reserva cancelada · BK0123456789ABCDEF0123');
    expect(message.text).toContain('Tu reserva fue cancelada.');
    expect(message.html).not.toContain('<script>alert(1)</script>');
    expect(message.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(message.html).toContain('Sin reembolso &amp; sin cambios');
  });
});

describe('MailerService transactional views', () => {
  beforeEach(() => {
    createTransport.mockReset();
  });

  it('envía la vista de verificación con el enlace del token', async () => {
    const { service, sendMail } = buildMailer();

    await service.sendVerificationEmail('jugador@example.com', 'tok-1');

    const message = sentMessage(sendMail);
    expect(message.subject).toBe('Verifica tu correo electrónico');
    expect(message.text).toContain(
      'http://localhost:5173/verify-email?token=tok-1',
    );
    expect(message.text).toContain('24 horas');
    expect(message.text).toContain(
      '¿Tienes dudas? Consulta las preguntas frecuentes: http://localhost:5173/faq',
    );
    expect(message.html).toContain('Verificar mi correo');
    expect(message.html).toContain(
      'Deporte, diversión y bienestar en un solo lugar',
    );
  });

  it('envía la vista de restablecimiento con el enlace del token', async () => {
    const { service, sendMail } = buildMailer();

    await service.sendPasswordResetEmail('jugador@example.com', 'tok-2');

    const message = sentMessage(sendMail);
    expect(message.subject).toBe('Recupera tu contraseña');
    expect(message.text).toContain(
      'http://localhost:5173/reset-password?token=tok-2',
    );
    expect(message.text).toContain('1 hora');
    expect(message.html).toContain('Restablecer mi contraseña');
  });

  it('usa el logo y el hero configurados por entorno', async () => {
    const { service, sendMail } = buildMailer({
      MAIL_LOGO_URL: 'https://cdn.globalsport.com/email/logo.png',
      MAIL_HERO_URL: 'https://cdn.globalsport.com/email/hero.jpg',
    });

    await service.sendVerificationEmail('jugador@example.com', 'tok-3');

    const message = sentMessage(sendMail);
    expect(message.html).toContain(
      'src="https://cdn.globalsport.com/email/logo.png"',
    );
    expect(message.html).toContain(
      'src="https://cdn.globalsport.com/email/hero.jpg"',
    );
    // El hero y el logo remotos no viajan como adjuntos inline.
    const cids = (message.attachments ?? []).map((item) => item.cid);
    expect(cids).not.toContain('brand-logo');
    expect(cids).not.toContain('hero-verification');
  });

  it('adjunta las imágenes de marca como inline cuando no hay URLs', async () => {
    const { service, sendMail } = buildMailer();

    await service.sendVerificationEmail('jugador@example.com', 'tok-7');

    const message = sentMessage(sendMail);
    expect(message.html).toContain('src="cid:brand-logo"');
    expect(message.html).toContain('src="cid:hero-verification"');
    expect(message.html).toContain('src="cid:brand-social"');
    expect(message.html).toContain('src="cid:brand-logo-white"');

    const attachments = message.attachments ?? [];
    expect(attachments.map((item) => item.cid)).toEqual(
      expect.arrayContaining([
        'brand-logo',
        'hero-verification',
        'brand-logo-white',
        'brand-social',
        'icon-info',
        'cta-check',
      ]),
    );
    for (const attachment of attachments) {
      expect(attachment.contentDisposition).toBe('inline');
    }
  });

  it('registra una vista previa en desarrollo cuando no hay SMTP', async () => {
    const { service, logger } = buildMailerWithoutTransport();

    await service.sendVerificationEmail('jugador@example.com', 'tok-4');

    expect(logger.raw.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'email_preview',
        to: 'j***@example.com',
      }),
      'email_preview',
    );
  });

  it('rechaza el envío en producción cuando no hay SMTP configurado', async () => {
    const { service, logger } = buildMailerWithoutTransport(true);

    const error = await service
      .sendVerificationEmail('jugador@example.com', 'tok-5')
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('EMAIL_NOT_CONFIGURED');
    expect((error as AppError).getStatus()).toBe(503);
    expect(logger.raw.info).not.toHaveBeenCalled();
  });

  it('mapea un fallo del transporte a EMAIL_DELIVERY_FAILED', async () => {
    const { service, sendMail, logger } = buildMailer();
    sendMail.mockRejectedValueOnce(new Error('smtp caído'));

    const error = await service
      .sendPasswordResetEmail('jugador@example.com', 'tok-6')
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('EMAIL_DELIVERY_FAILED');
    expect(logger.raw.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'email_delivery_failed',
        to: 'j***@example.com',
      }),
      'email_delivery_failed',
    );
  });
});
