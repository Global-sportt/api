import { Injectable } from '@nestjs/common';
import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import { maskPhoneSuffix } from '@/common/privacy/mask-phone';
import {
  AppConfigService,
  type WhatsAppConfig,
} from '@/config/app-config.service';

/** Texto del mensaje cuando no hay plantilla aprobada configurada. */
export function loginCodeText(code: string, ttlMinutes: number): string {
  return `Tu código para ingresar a Global Sport es ${code}. Vence en ${ttlMinutes} minutos y sirve una sola vez.`;
}

/**
 * Cuerpo que espera la Cloud API de WhatsApp.
 *
 * Con plantilla aprobada se manda la plantilla (obligatoria para mensajes que
 * inicia la empresa) con el código como variable del cuerpo. Sin plantilla se
 * manda texto libre, que solo se entrega si el número tiene una ventana de
 * servicio abierta; sirve para desarrollo y pruebas locales.
 */
export function whatsappMessageBody(
  config: WhatsAppConfig,
  phone: string,
  code: string,
  ttlMinutes: number,
): Record<string, unknown> {
  if (config.templateName) {
    return {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: phone,
      type: 'template',
      template: {
        name: config.templateName,
        language: { code: config.templateLanguage },
        components: [
          {
            type: 'body',
            parameters: [{ type: 'text', text: code }],
          },
        ],
      },
    };
  }

  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: phone,
    type: 'text',
    text: { preview_url: false, body: loginCodeText(code, ttlMinutes) },
  };
}

/**
 * Envío de mensajes por la Cloud API de WhatsApp.
 *
 * Sin configuración no hay entrega silenciosa: en desarrollo se registra una
 * vista previa (como el transporte de correo) y en producción se responde 503.
 */
@Injectable()
export class WhatsAppService {
  constructor(
    private readonly config: AppConfigService,
    private readonly logger: AppLogger,
  ) {}

  get isConfigured(): boolean {
    return this.config.whatsapp !== null;
  }

  async sendLoginCode(phone: string, code: string): Promise<void> {
    const whatsapp = this.config.whatsapp;
    const ttlMinutes = Math.max(
      1,
      Math.round(this.config.whatsappCodeTtlMs / 60_000),
    );

    if (!whatsapp) {
      if (this.config.isProduction) {
        throw new AppError(
          503,
          'WHATSAPP_NOT_CONFIGURED',
          'El envío de códigos por WhatsApp no está configurado.',
        );
      }
      this.logger.raw.info(
        {
          event: 'whatsapp_preview',
          to: maskPhoneSuffix(phone),
          text: loginCodeText(code, ttlMinutes),
        },
        'whatsapp_preview',
      );
      return;
    }

    const url = `${whatsapp.apiBaseUrl}/${whatsapp.phoneNumberId}/messages`;
    const response = await globalThis
      .fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${whatsapp.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(
          whatsappMessageBody(whatsapp, phone, code, ttlMinutes),
        ),
        signal: AbortSignal.timeout(whatsapp.timeoutMs),
      })
      .catch((error: unknown) => this.fail(phone, error));

    if (!response.ok) {
      this.fail(phone, new Error(`WhatsApp respondió ${response.status}`));
    }
  }

  private fail(phone: string, error: unknown): never {
    // Nunca se registra el código ni el celular completo.
    this.logger.raw.error(
      {
        event: 'whatsapp_delivery_failed',
        to: maskPhoneSuffix(phone),
        err: error,
      },
      'whatsapp_delivery_failed',
    );
    throw new AppError(
      502,
      'WHATSAPP_DELIVERY_FAILED',
      'No pudimos enviar el código por WhatsApp. Intenta de nuevo en unos minutos.',
    );
  }
}
