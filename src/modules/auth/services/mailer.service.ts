import { Injectable } from '@nestjs/common';
import nodemailer, { Transporter } from 'nodemailer';
import { AppConfigService } from '@/config/app-config.service';
import { AppLogger } from '@/common/logging/app-logger.service';
import { AppError } from '@/common/errors/app-error';
import {
  type EmailBrandOptions,
  renderPasswordResetEmail,
  renderVerificationEmail,
} from '@/modules/auth/emails/email-templates';
import {
  portalBookingPaymentUrl,
  portalFaqUrl,
} from '@/modules/auth/emails/email-links';
import {
  type BookingEmailDetails,
  bookingEmailRows,
  renderBookingEmailLayout,
} from '@/modules/auth/emails/booking-email-layout';
import { emailInlineImages } from '@/modules/auth/emails/email-assets';

export type { BookingEmailDetails };

interface MailInput {
  to: string;
  subject: string;
  text: string;
  html: string;
  images: string[];
}

@Injectable()
export class MailerService {
  private readonly transporter: Transporter | null;

  constructor(
    private readonly config: AppConfigService,
    private readonly logger: AppLogger,
  ) {
    const smtp = config.smtp;
    this.transporter = smtp
      ? nodemailer.createTransport({
          host: smtp.host,
          port: smtp.port,
          secure: smtp.secure,
          auth: smtp.user
            ? {
                user: smtp.user,
                pass: smtp.pass,
              }
            : undefined,
        })
      : null;
  }

  async sendVerificationEmail(to: string, token: string): Promise<void> {
    await this.send({
      to,
      ...renderVerificationEmail(token, this.brandOptions()),
    });
  }

  async sendPasswordResetEmail(to: string, token: string): Promise<void> {
    await this.send({
      to,
      ...renderPasswordResetEmail(token, this.brandOptions()),
    });
  }

  private brandOptions(): EmailBrandOptions {
    return {
      webAppUrl: this.config.env.WEB_APP_URL,
      portalUrl: this.config.env.PORTAL_PUBLIC_URL,
      logoUrl: this.config.env.MAIL_LOGO_URL,
      heroImageUrl: this.config.env.MAIL_HERO_URL,
    };
  }

  /** Base del portal público: mismo origen que la web app salvo despliegue aparte. */
  private portalBaseUrl(): string {
    return this.config.env.PORTAL_PUBLIC_URL ?? this.config.env.WEB_APP_URL;
  }

  private inlineAttachments(cids: string[]): Array<{
    cid: string;
    filename: string;
    content: Buffer;
    contentDisposition: 'inline';
  }> {
    return emailInlineImages(cids).map((image) => ({
      ...image,
      contentDisposition: 'inline' as const,
    }));
  }

  async sendBookingPaymentLinkEmail(
    to: string,
    bookingId: string,
    details: BookingEmailDetails,
  ): Promise<void> {
    const paymentUrl = portalBookingPaymentUrl(this.portalBaseUrl(), bookingId);
    const faqUrl = portalFaqUrl(this.portalBaseUrl());
    const rows = bookingEmailRows(details);
    // Sin id válido no hay enlace: mejor un correo sin botón que una URL
    // construida con un valor que el portal no sabe resolver.
    const paymentBlock = paymentUrl
      ? [
          `Paga en línea: ${paymentUrl}`,
          '',
          'Comparte este enlace solo contigo; desde ahí completarás el pago seguro.',
        ]
      : ['Completa el pago desde el portal del establecimiento.'];
    await this.send(
      {
        to,
        subject: `Completa el pago de tu reserva · ${details.publicCode}`,
        text: [
          'Tu reserva está pendiente de pago con tarjeta.',
          '',
          ...rows.map(([label, value]) => `${label}: ${value}`),
          '',
          ...paymentBlock,
          '',
          `¿Tienes dudas? Consulta las preguntas frecuentes: ${faqUrl}`,
        ].join('\n'),
        images: [],
        html: renderBookingEmailLayout({
          title: 'Pago pendiente',
          intro: paymentUrl
            ? 'Tu reserva quedó registrada. Completa el pago con tarjeta en el enlace siguiente.'
            : 'Tu reserva quedó registrada y sigue pendiente del pago con tarjeta.',
          rows,
          footer: 'Si ya pagaste, ignora este mensaje.',
          actionUrl: paymentUrl ?? undefined,
          actionLabel: 'Pagar reserva',
          faqUrl,
        }),
      },
      { requireTransporter: true },
    );
  }

  async sendBookingCreatedEmail(
    to: string,
    details: BookingEmailDetails,
  ): Promise<void> {
    const rows = bookingEmailRows(details);
    const faqUrl = portalFaqUrl(this.portalBaseUrl());
    await this.send({
      to,
      subject: `Reserva confirmada · ${details.publicCode}`,
      text: [
        'Tu reserva quedó registrada.',
        '',
        ...rows.map(([label, value]) => `${label}: ${value}`),
        '',
        'Conserva este correo como comprobante de tu reserva.',
        '',
        `¿Tienes dudas? Consulta las preguntas frecuentes: ${faqUrl}`,
      ].join('\n'),
      images: [],
      html: renderBookingEmailLayout({
        title: 'Reserva confirmada',
        intro: 'Tu reserva quedó registrada con estos datos.',
        rows,
        footer: 'Conserva este correo como comprobante de tu reserva.',
        faqUrl,
      }),
    });
  }

  async sendBookingCancelledEmail(
    to: string,
    details: BookingEmailDetails,
  ): Promise<void> {
    const rows = bookingEmailRows(details);
    const faqUrl = portalFaqUrl(this.portalBaseUrl());
    await this.send({
      to,
      subject: `Reserva cancelada · ${details.publicCode}`,
      text: [
        'Tu reserva fue cancelada.',
        '',
        ...rows.map(([label, value]) => `${label}: ${value}`),
        '',
        'Si tienes dudas sobre la cancelación, contacta al establecimiento.',
        '',
        `¿Tienes dudas? Consulta las preguntas frecuentes: ${faqUrl}`,
      ].join('\n'),
      images: [],
      html: renderBookingEmailLayout({
        title: 'Reserva cancelada',
        intro: 'Tu reserva fue cancelada con estos datos.',
        rows,
        footer: 'Si tienes dudas sobre la cancelación, contacta al establecimiento.',
        faqUrl,
      }),
    });
  }

  private async send(
    input: MailInput,
    options?: { requireTransporter?: boolean },
  ): Promise<void> {
    if (!this.transporter) {
      if (this.config.isProduction || options?.requireTransporter) {
        throw new AppError(
          503,
          'EMAIL_NOT_CONFIGURED',
          'El envío de correos no está configurado.',
        );
      }

      this.logger.raw.info(
        {
          event: 'email_preview',
          to: this.maskEmail(input.to),
          subject: input.subject,
          text: input.text,
        },
        'email_preview',
      );
      return;
    }

    try {
      await this.transporter.sendMail({
        from: this.config.env.MAIL_FROM,
        to: input.to,
        subject: input.subject,
        text: input.text,
        html: input.html,
        attachments: this.inlineAttachments(input.images),
      });
    } catch (error) {
      this.logger.raw.error(
        {
          event: 'email_delivery_failed',
          to: this.maskEmail(input.to),
          subject: input.subject,
          err: error,
        },
        'email_delivery_failed',
      );
      throw new AppError(
        503,
        'EMAIL_DELIVERY_FAILED',
        'No pudimos enviar el correo. Intenta de nuevo en unos minutos.',
      );
    }
  }

  private maskEmail(email: string): string {
    const [local, domain] = email.split('@');
    if (!domain) return '***';
    const visible = local.slice(0, 1);
    return `${visible}***@${domain}`;
  }
}
