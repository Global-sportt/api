import type { AppConfigService, WhatsAppConfig } from '@/config/app-config.service';
import {
  WhatsAppService,
  loginCodeText,
  whatsappMessageBody,
} from '@/modules/auth/services/whatsapp.service';

const WHATSAPP: WhatsAppConfig = {
  apiBaseUrl: 'https://graph.facebook.test/v20.0',
  phoneNumberId: '123456',
  accessToken: 'token-de-prueba',
  templateName: null,
  templateLanguage: 'es',
  templateHasButton: false,
  marketingTemplateName: null,
  marketingTemplateLanguage: 'es',
  timeoutMs: 2000,
};

const TTL_MS = 15 * 60 * 1000;

function buildService(
  options: { whatsapp?: WhatsAppConfig | null; production?: boolean } = {},
) {
  const logger = { raw: { info: jest.fn(), error: jest.fn(), warn: jest.fn() } };
  const config = {
    whatsapp: options.whatsapp === undefined ? WHATSAPP : options.whatsapp,
    whatsappCodeTtlMs: TTL_MS,
    isProduction: options.production ?? false,
  } as unknown as AppConfigService;
  return { service: new WhatsAppService(config, logger as never), logger };
}

describe('whatsappMessageBody', () => {
  it('usa la plantilla aprobada con el código como variable del cuerpo', () => {
    const body = whatsappMessageBody(
      { ...WHATSAPP, templateName: 'codigo_acceso' },
      '573001234567',
      '123456',
      15,
    );

    expect(body).toMatchObject({
      messaging_product: 'whatsapp',
      to: '573001234567',
      type: 'template',
      template: {
        name: 'codigo_acceso',
        language: { code: 'es' },
        components: [
          { type: 'body', parameters: [{ type: 'text', text: '123456' }] },
        ],
      },
    });
  });

  it('con plantilla de botón envía el código también en el componente button', () => {
    const body = whatsappMessageBody(
      { ...WHATSAPP, templateName: 'codigo_acceso', templateHasButton: true },
      '573001234567',
      '123456',
      15,
    );

    expect(body).toMatchObject({
      to: '573001234567',
      type: 'template',
      template: {
        name: 'codigo_acceso',
        language: { code: 'es' },
        components: [
          { type: 'body', parameters: [{ type: 'text', text: '123456' }] },
          {
            type: 'button',
            sub_type: 'url',
            index: '0',
            parameters: [{ type: 'text', text: '123456' }],
          },
        ],
      },
    });
  });

  it('sin plantilla envía texto libre con el código y la vigencia', () => {
    const body = whatsappMessageBody(WHATSAPP, '573001234567', '123456', 15);

    expect(body).toMatchObject({
      messaging_product: 'whatsapp',
      to: '573001234567',
      type: 'text',
      text: { preview_url: false, body: loginCodeText('123456', 15) },
    });
    expect(JSON.stringify(body)).toContain('123456');
    expect(JSON.stringify(body)).toContain('15 minutos');
  });
});

describe('WhatsAppService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('en desarrollo sin configuración registra la vista previa y no llama a la API', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    const { service, logger } = buildService({ whatsapp: null });

    await service.sendLoginCode('573001234567', '123456');

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(logger.raw.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'whatsapp_preview',
        to: '****4567',
        text: loginCodeText('123456', 15),
      }),
      'whatsapp_preview',
    );
  });

  it('en producción sin configuración responde 503', async () => {
    const { service } = buildService({ whatsapp: null, production: true });

    await expect(
      service.sendLoginCode('573001234567', '123456'),
    ).rejects.toMatchObject({
      status: 503,
      code: 'WHATSAPP_NOT_CONFIGURED',
    });
  });

  it('envía el código a la Cloud API con el token de la configuración', async () => {
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue({ ok: true, status: 200 } as Response);
    const { service } = buildService();

    await service.sendLoginCode('573001234567', '123456');

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(
      'https://graph.facebook.test/v20.0/123456/messages',
    );
    expect(init).toMatchObject({
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-de-prueba',
        'Content-Type': 'application/json',
      },
    });
    expect(JSON.parse(String(init?.body))).toMatchObject({
      to: '573001234567',
      type: 'text',
    });
  });

  it('traduce un rechazo del proveedor a 502 sin exponer la respuesta', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue({ ok: false, status: 500 } as Response);
    const { service, logger } = buildService();

    await expect(
      service.sendLoginCode('573001234567', '123456'),
    ).rejects.toMatchObject({
      status: 502,
      code: 'WHATSAPP_DELIVERY_FAILED',
    });
    expect(logger.raw.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'whatsapp_delivery_failed',
        to: '****4567',
      }),
      'whatsapp_delivery_failed',
    );
  });

  it('traduce un fallo de red a 502 con el código de entrega', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('ETIMEDOUT'));
    const { service } = buildService();

    await expect(
      service.sendLoginCode('573001234567', '123456'),
    ).rejects.toMatchObject({
      status: 502,
      code: 'WHATSAPP_DELIVERY_FAILED',
      message: 'No pudimos enviar el código por WhatsApp. Intenta de nuevo en unos minutos.',
    });
  });

  it('envía la campaña con la plantilla aprobada: banner en cabecera y título/mensaje en el cuerpo', async () => {
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue({ ok: true, status: 200 } as Response);
    const { service } = buildService({
      whatsapp: { ...WHATSAPP, marketingTemplateName: 'promocion' },
    });

    await service.sendCampaignMessage({
      to: '573001234567',
      title: 'Torneo de fin de semana',
      message: 'Inscribe tu equipo en la app.',
      bannerUrl: 'https://cdn.example.test/marketing/banners/banner.jpg',
    });

    const body = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
    expect(body).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '573001234567',
      type: 'template',
      template: {
        name: 'promocion',
        language: { code: 'es' },
        components: [
          {
            type: 'header',
            parameters: [
              {
                type: 'image',
                image: { link: 'https://cdn.example.test/marketing/banners/banner.jpg' },
              },
            ],
          },
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'Torneo de fin de semana' },
              { type: 'text', text: 'Inscribe tu equipo en la app.' },
            ],
          },
        ],
      },
    });
  });

  it('sin plantilla de Marketing o sin WhatsApp no envía la campaña', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    const campaign = {
      to: '573001234567',
      title: 'Torneo de fin de semana',
      message: 'Inscribe tu equipo en la app.',
      bannerUrl: 'https://cdn.example.test/marketing/banners/banner.jpg',
    };

    await expect(
      buildService().service.sendCampaignMessage(campaign),
    ).rejects.toMatchObject({
      status: 503,
      code: 'MARKETING_TEMPLATE_NOT_CONFIGURED',
    });
    await expect(
      buildService({ whatsapp: null }).service.sendCampaignMessage(campaign),
    ).rejects.toMatchObject({
      status: 503,
      code: 'WHATSAPP_NOT_CONFIGURED',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('campaña: un rechazo del proveedor responde 502 con su propio mensaje', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue({ ok: false, status: 500 } as Response);
    const { service } = buildService({
      whatsapp: { ...WHATSAPP, marketingTemplateName: 'promocion' },
    });

    await expect(
      service.sendCampaignMessage({
        to: '573001234567',
        title: 'Torneo',
        message: 'Mensaje de prueba',
        bannerUrl: 'https://cdn.example.test/marketing/banners/banner.jpg',
      }),
    ).rejects.toMatchObject({
      status: 502,
      code: 'WHATSAPP_DELIVERY_FAILED',
      message: 'No pudimos enviar el mensaje de Marketing por WhatsApp.',
    });
  });
});
