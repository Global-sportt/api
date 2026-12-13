import { Injectable } from '@nestjs/common';
import nodemailer, { Transporter } from 'nodemailer';
import { AppConfigService } from '@/config/app-config.service';
import { AppLogger } from '@/common/logging/app-logger.service';
import { AppError } from '@/common/errors/app-error';
import { emailInlineImages } from '@/modules/auth/emails/email-assets';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  images: string[];
}

/** Códigos con los que el llamador quiere reportar un fallo de entrega. */
export interface MailFailureCodes {
  notConfigured: string;
  failed: string;
  failedMessage: string;
}

/**
 * Transporte SMTP compartido.
 *
 * Vive separado de `MailerService` (que arma las plantillas) para que otros
 * módulos puedan notificar sin duplicar el pool de nodemailer, y para que la
 * política de «sin transporte no hay entrega silenciosa» sea explícita:
 * `deliver` conserva la vista previa de desarrollo de los correos de auth y
 * `deliverStrict` la prohíbe.
 */
@Injectable()
export class MailTransport {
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

  /** `false` cuando no hay SMTP configurado (el envío no puede ocurrir). */
  get isConfigured(): boolean {
    return this.transporter !== null;
  }

  /**
   * Envío de los correos de autenticación/reserva.
   *
   * En desarrollo, sin transporte, registra una vista previa en vez de fallar;
   * en producción (o con `requireTransporter`) responde 503.
   */
  async deliver(
    message: MailMessage,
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

      this.logPreview(message);
      return;
    }

    await this.sendNow(message, {
      code: 'EMAIL_DELIVERY_FAILED',
      message: 'No pudimos enviar el correo. Intenta de nuevo en unos minutos.',
    });
  }

  /**
   * Envío de notificaciones de negocio.
   *
   * Nunca cae en la vista previa: si falta el transporte o el proveedor falla,
   * el llamador recibe un 503 y puede decir la verdad al usuario.
   */
  async deliverStrict(
    message: MailMessage,
    codes: MailFailureCodes,
  ): Promise<void> {
    if (!this.transporter) {
      throw new AppError(
        503,
        codes.notConfigured,
        'El envío de correos no está configurado.',
      );
    }

    await this.sendNow(message, {
      code: codes.failed,
      message: codes.failedMessage,
    });
  }

  private async sendNow(
    message: MailMessage,
    failure: { code: string; message: string },
  ): Promise<void> {
    try {
      await this.transporter?.sendMail({
        from: this.config.env.MAIL_FROM,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        attachments: this.inlineAttachments(message.images),
      });
    } catch (error) {
      this.logger.raw.error(
        {
          event: 'email_delivery_failed',
          to: this.maskEmail(message.to),
          subject: message.subject,
          err: error,
        },
        'email_delivery_failed',
      );
      throw new AppError(503, failure.code, failure.message);
    }
  }

  private logPreview(message: MailMessage): void {
    this.logger.raw.info(
      {
        event: 'email_preview',
        to: this.maskEmail(message.to),
        subject: message.subject,
        text: message.text,
      },
      'email_preview',
    );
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

  private maskEmail(email: string): string {
    const [local, domain] = email.split('@');
    if (!domain) return '***';
    const visible = local.slice(0, 1);
    return `${visible}***@${domain}`;
  }
}
