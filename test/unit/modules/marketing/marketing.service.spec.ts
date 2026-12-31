import { MarketingCampaignStatus } from '@prisma/client';
import type { AppConfigService } from '@/config/app-config.service';
import { MarketingService } from '@/modules/marketing/marketing.service';

const CAMPAIGN_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const BANNER = 'https://cdn.example.test/marketing/banners/banner.jpg';

function campaignRow(overrides: Record<string, unknown> = {}) {
  const now = new Date('2026-12-31T10:00:00.000Z');
  return {
    id: CAMPAIGN_ID,
    title: 'Torneo de fin de semana',
    message: 'Inscribe tu equipo en la app.',
    bannerUrl: BANNER,
    status: MarketingCampaignStatus.draft,
    createdByUserId: 'user-admin',
    recipients: 0,
    sentCount: 0,
    failedCount: 0,
    skippedCount: 0,
    sentAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function buildService(options?: {
  template?: string | null;
  whatsappEnabled?: boolean;
  maxRecipients?: number;
  users?: Array<{ profile: { phone: string | null } | null }>;
  sendFails?: (phone: string) => boolean;
}) {
  const prisma = {
    marketingCampaign: {
      findMany: jest.fn().mockResolvedValue([campaignRow()]),
      findUnique: jest.fn().mockResolvedValue(campaignRow()),
      create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
        campaignRow(data),
      ),
      update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
        campaignRow(data),
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    user: {
      findMany: jest.fn().mockResolvedValue(options?.users ?? []),
    },
  };
  const whatsapp = {
    sendCampaignMessage: jest.fn().mockImplementation(async ({ to }: { to: string }) => {
      if (options?.sendFails?.(to)) throw new Error('whatsapp caido');
    }),
  };
  const logger = { raw: { info: jest.fn(), warn: jest.fn() } };
  const config = {
    whatsapp:
      options?.whatsappEnabled === false
        ? null
        : {
            apiBaseUrl: 'https://graph.facebook.test/v20.0',
            phoneNumberId: '123',
            accessToken: 'token',
            templateName: null,
            templateLanguage: 'es',
            marketingTemplateName:
              options?.template === undefined ? 'promocion' : options.template,
            marketingTemplateLanguage: 'es',
            timeoutMs: 2000,
          },
    env: {
      MARKETING_MAX_RECIPIENTS: options?.maxRecipients ?? 50,
      MARKETING_SEND_CONCURRENCY: 2,
    },
    r2Config: { publicBaseUrl: 'https://cdn.example.test' },
  } as unknown as AppConfigService;

  const service = new MarketingService(
    prisma as never,
    whatsapp as never,
    config,
    logger as never,
  );
  return { service, prisma, whatsapp, logger };
}

describe('MarketingService', () => {
  it('lista las campañas de la más reciente a la más antigua', async () => {
    const { service, prisma } = buildService();

    const result = await service.list();

    expect(prisma.marketingCampaign.findMany).toHaveBeenCalledWith({
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    expect(result[0]).toMatchObject({
      id: CAMPAIGN_ID,
      status: 'draft',
      bannerUrl: BANNER,
      sentAt: null,
    });
  });

  it('crea el borrador con el banner del dominio de imágenes', async () => {
    const { service, prisma } = buildService();

    const created = await service.create('user-admin', {
      title: ' Torneo de fin de semana ',
      message: ' Inscribe tu equipo en la app. ',
      bannerUrl: ` ${BANNER} `,
    });

    expect(prisma.marketingCampaign.create).toHaveBeenCalledWith({
      data: {
        title: 'Torneo de fin de semana',
        message: 'Inscribe tu equipo en la app.',
        bannerUrl: BANNER,
        createdByUserId: 'user-admin',
      },
    });
    expect(created.status).toBe('draft');
  });

  it('rechaza un banner de otro dominio', async () => {
    const { service, prisma } = buildService();

    await expect(
      service.create('user-admin', {
        title: 'Torneo',
        message: 'Mensaje de prueba',
        bannerUrl: 'https://otro.example/ajeno.jpg',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(prisma.marketingCampaign.create).not.toHaveBeenCalled();
  });

  it('edita solo campañas en borrador y con algún cambio', async () => {
    const { service, prisma } = buildService();

    await expect(
      service.update(CAMPAIGN_ID, {}),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    await service.update(CAMPAIGN_ID, { title: ' Nuevo título ' });
    expect(prisma.marketingCampaign.update).toHaveBeenCalledWith({
      where: { id: CAMPAIGN_ID },
      data: { title: 'Nuevo título' },
    });

    prisma.marketingCampaign.findUnique.mockResolvedValue(
      campaignRow({ status: MarketingCampaignStatus.sent }),
    );
    await expect(
      service.update(CAMPAIGN_ID, { title: 'Tarde' }),
    ).rejects.toMatchObject({ status: 409, code: 'MARKETING_CAMPAIGN_LOCKED' });
  });

  it('devuelve 404 cuando la campaña no existe', async () => {
    const { service, prisma } = buildService();
    prisma.marketingCampaign.findUnique.mockResolvedValue(null);

    await expect(service.get(CAMPAIGN_ID)).rejects.toMatchObject({
      status: 404,
      code: 'MARKETING_CAMPAIGN_NOT_FOUND',
    });
  });

  it('envía la campaña a los clientes con celular válido y único', async () => {
    const { service, prisma, whatsapp } = buildService({
      users: [
        { profile: { phone: '300 123 4567' } },
        { profile: { phone: '3001234567' } },
        { profile: { phone: '1012345678' } },
        { profile: { phone: '+57 311 222 3344' } },
        { profile: { phone: null } },
      ],
    });

    const result = await service.send(CAMPAIGN_ID);

    expect(prisma.marketingCampaign.updateMany).toHaveBeenCalledWith({
      where: { id: CAMPAIGN_ID, status: MarketingCampaignStatus.draft },
      data: { status: MarketingCampaignStatus.sending },
    });
    expect(
      whatsapp.sendCampaignMessage.mock.calls.map(([message]) => message).sort(
        (left, right) => left.to.localeCompare(right.to),
      ),
    ).toEqual([
      {
        to: '573001234567',
        title: 'Torneo de fin de semana',
        message: 'Inscribe tu equipo en la app.',
        bannerUrl: BANNER,
      },
      {
        to: '573112223344',
        title: 'Torneo de fin de semana',
        message: 'Inscribe tu equipo en la app.',
        bannerUrl: BANNER,
      },
    ]);
    expect(result).toMatchObject({
      recipients: 2,
      sent: 2,
      failed: 0,
      skipped: 3,
      truncated: false,
    });
    expect(prisma.marketingCampaign.update).toHaveBeenCalledWith({
      where: { id: CAMPAIGN_ID },
      data: expect.objectContaining({
        status: MarketingCampaignStatus.sent,
        recipients: 2,
        sentCount: 2,
        failedCount: 0,
        skippedCount: 3,
        sentAt: expect.any(Date),
      }),
    });
  });

  it('un fallo de entrega no corta el resto y se cuenta aparte', async () => {
    const { service, prisma, whatsapp, logger } = buildService({
      users: [
        { profile: { phone: '3001234567' } },
        { profile: { phone: '3112223344' } },
      ],
      sendFails: (phone) => phone === '573001234567',
    });

    const result = await service.send(CAMPAIGN_ID);

    expect(whatsapp.sendCampaignMessage).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ recipients: 2, sent: 1, failed: 1 });
    expect(prisma.marketingCampaign.update).toHaveBeenCalledWith({
      where: { id: CAMPAIGN_ID },
      data: expect.objectContaining({
        status: MarketingCampaignStatus.sent,
        sentCount: 1,
        failedCount: 1,
      }),
    });
    expect(logger.raw.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'marketing_delivery_failed',
        to: '****4567',
      }),
      'marketing_delivery_failed',
    );
  });

  it('si no se entregó ningún mensaje la campaña queda fallida', async () => {
    const { service, prisma } = buildService({
      users: [{ profile: { phone: '3001234567' } }],
      sendFails: () => true,
    });

    const result = await service.send(CAMPAIGN_ID);

    expect(result).toMatchObject({ sent: 0, failed: 1 });
    expect(prisma.marketingCampaign.update).toHaveBeenCalledWith({
      where: { id: CAMPAIGN_ID },
      data: expect.objectContaining({
        status: MarketingCampaignStatus.failed,
      }),
    });
  });

  it('no repite un envío ni reclama una campaña que ya salió', async () => {
    const sent = buildService();
    sent.prisma.marketingCampaign.findUnique.mockResolvedValue(
      campaignRow({ status: MarketingCampaignStatus.sent }),
    );
    await expect(sent.service.send(CAMPAIGN_ID)).rejects.toMatchObject({
      status: 409,
      code: 'MARKETING_ALREADY_SENT',
    });
    expect(sent.whatsapp.sendCampaignMessage).not.toHaveBeenCalled();

    const raced = buildService();
    raced.prisma.marketingCampaign.updateMany.mockResolvedValue({ count: 0 });
    await expect(raced.service.send(CAMPAIGN_ID)).rejects.toMatchObject({
      status: 409,
      code: 'MARKETING_ALREADY_SENT',
    });
    expect(raced.whatsapp.sendCampaignMessage).not.toHaveBeenCalled();
  });

  it('sin WhatsApp o sin plantilla de Marketing no reclama ni envía', async () => {
    const noTemplate = buildService({ template: null });
    await expect(noTemplate.service.send(CAMPAIGN_ID)).rejects.toMatchObject({
      status: 503,
      code: 'MARKETING_TEMPLATE_NOT_CONFIGURED',
    });

    const noWhatsapp = buildService({ whatsappEnabled: false });
    await expect(noWhatsapp.service.send(CAMPAIGN_ID)).rejects.toMatchObject({
      status: 503,
      code: 'WHATSAPP_NOT_CONFIGURED',
    });

    expect(noTemplate.prisma.marketingCampaign.updateMany).not.toHaveBeenCalled();
    expect(noWhatsapp.prisma.marketingCampaign.updateMany).not.toHaveBeenCalled();
  });

  it('avisa cuando hay más clientes que el tope por envío', async () => {
    const { service } = buildService({
      maxRecipients: 1,
      users: [
        { profile: { phone: '3001234567' } },
        { profile: { phone: '3112223344' } },
      ],
    });

    const result = await service.send(CAMPAIGN_ID);

    expect(result).toMatchObject({ recipients: 1, sent: 1, truncated: true });
  });
});
