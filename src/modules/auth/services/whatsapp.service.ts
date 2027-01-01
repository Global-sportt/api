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
 * inicia la empresa) con el código como variable del cuerpo. Si la plantilla
 * trae botón de copiar o autocompletar código (`templateHasButton`), el mismo
 * código viaja también en el componente `button` (sub_type url, index 0); sin
 * botón solo se envía el cuerpo. Sin plantilla se manda texto libre, que solo
 * se entrega si el número tiene una ventana de servicio abierta; sirve para
 * desarrollo y pruebas locales.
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
          ...(config.templateHasButton
            ? [
                {
                  type: 'button',
                  sub_type: 'url',
                  index: '0',
                  parameters: [{ type: 'text', text: code }],
                },
              ]
            : []),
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

export interface CampaignMessage {
  /** Celular normalizado (`57` + 10 dígitos). */
  to: string;
  title: string;
  message: string;
  /** URL pública del banner: cabecera de imagen de la plantilla. */
  bannerUrl: string;
}

/**
 * Mensaje de una campaña de Marketing.
 *
 * Usa la plantilla aprobada de WhatsApp: el banner va como cabecera de imagen y
 * el título y el mensaje como variables `{{1}}` y `{{2}}` del cuerpo. Sin
 * plantilla aprobada no se puede iniciar la conversación, así que no hay rama
 * de texto libre.
 */
export function campaignMessageBody(
  config: WhatsAppConfig,
  campaign: CampaignMessage,
): Record<string, unknown> {
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: campaign.to,
    type: 'template',
    template: {
      name: config.marketingTemplateName,
      language: { code: config.marketingTemplateLanguage },
      components: [
        {
          type: 'header',
          parameters: [{ type: 'image', image: { link: campaign.bannerUrl } }],
        },
        {
          type: 'body',
          parameters: [
            { type: 'text', text: campaign.title },
            { type: 'text', text: campaign.message },
          ],
        },
      ],
    },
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

    await this.deliver(
      whatsappMessageBody(whatsapp, phone, code, ttlMinutes),
      phone,
      'No pudimos enviar el código por WhatsApp. Intenta de nuevo en unos minutos.',
    );
  }

  /**
   * Envía una campaña de Marketing a un celular.
   *
   * Exige el bloque de WhatsApp y una plantilla de marketing aprobada: un
   * mensaje publicitario inicia la conversación y WhatsApp solo lo entrega con
   * plantilla autorizada.
   */
  async sendCampaignMessage(campaign: CampaignMessage): Promise<void> {
    const whatsapp = this.config.whatsapp;
    if (!whatsapp) {
      throw new AppError(
        503,
        'WHATSAPP_NOT_CONFIGURED',
        'El envío por WhatsApp no está configurado.',
      );
    }
    if (!whatsapp.marketingTemplateName) {
      throw new AppError(
        503,
        'MARKETING_TEMPLATE_NOT_CONFIGURED',
        'La plantilla de WhatsApp para Marketing no está configurada.',
      );
    }

    await this.deliver(
      campaignMessageBody(whatsapp, campaign),
      campaign.to,
      'No pudimos enviar el mensaje de Marketing por WhatsApp.',
    );
  }

  private async deliver(
    payload: Record<string, unknown>,
    phone: string,
    failureMessage: string,
  ): Promise<void> {
    const whatsapp = this.config.whatsapp;
    if (!whatsapp) {
      throw new AppError(
        503,
        'WHATSAPP_NOT_CONFIGURED',
        'El envío por WhatsApp no está configurado.',
      );
    }

    const url = `${whatsapp.apiBaseUrl}/${whatsapp.phoneNumberId}/messages`;
    const response = await globalThis
      .fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${whatsapp.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(whatsapp.timeoutMs),
      })
      .catch((error: unknown) =>
        this.fail(phone, failureMessage, error),
      );

    if (!response.ok) {
      this.fail(
        phone,
        failureMessage,
        new Error(`WhatsApp respondió ${response.status}`),
      );
    }
  }

  private fail(
    phone: string,
    message: string,
    error: unknown,
  ): never {
    // Nunca se registra el contenido del mensaje ni el celular completo.
    this.logger.raw.error(
      {
        event: 'whatsapp_delivery_failed',
        to: maskPhoneSuffix(phone),
        err: error,
      },
      'whatsapp_delivery_failed',
    );
    throw new AppError(502, 'WHATSAPP_DELIVERY_FAILED', message);
  }
}
