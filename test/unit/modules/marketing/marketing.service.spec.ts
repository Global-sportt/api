import {
  MarketingCampaignStatus,
  MarketingDeliveryStatus,
} from '@prisma/client';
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
    audienceCityCode: null,
    audienceCityName: null,
    audienceMinAge: null,
    audienceMaxAge: null,
    recipients: 0,
    sentCount: 0,
    failedCount: 0,
    skippedCount: 0,
    truncated: false,
    sentAt: null,
    dispatchLeaseId: null,
    dispatchLeaseExpiresAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

const NO_AUDIENCE_COLUMNS = {
  audienceCityCode: null,
  audienceCityName: null,
  audienceMinAge: null,
  audienceMaxAge: null,
};

function buildService(options?: {
  template?: string | null;
  whatsappEnabled?: boolean;
  maxRecipients?: number;
  users?: Array<{ profile: { phone: string | null } | null }>;
  deliveries?: Array<{ phone: string; status: MarketingDeliveryStatus }>;
  sendFails?: (phone: string) => boolean;
}) {
  interface DeliveryRow {
    id: string;
    campaignId: string;
    phone: string;
    status: MarketingDeliveryStatus;
    sentAt: Date | null;
  }
  const deliveryRows: DeliveryRow[] = (options?.deliveries ?? []).map(
    (row, index) => ({
      id: `d-${index + 1}`,
      campaignId: CAMPAIGN_ID,
      phone: row.phone,
      status: row.status,
      sentAt: row.status === MarketingDeliveryStatus.sent ? new Date() : null,
    }),
  );
  const matchesStatus = (
    status: MarketingDeliveryStatus,
    whereStatus: unknown,
  ): boolean => {
    if (whereStatus === undefined) return true;
    if (typeof whereStatus === 'string') return status === whereStatus;
    if (whereStatus && typeof whereStatus === 'object' && 'not' in whereStatus) {
      return status !== (whereStatus as { not: MarketingDeliveryStatus }).not;
    }
    if (whereStatus && typeof whereStatus === 'object' && 'in' in whereStatus) {
      return (whereStatus as { in: MarketingDeliveryStatus[] }).in.includes(
        status,
      );
    }
    return false;
  };
  const matchesDelivery = (
    row: DeliveryRow,
    where: Record<string, unknown>,
  ): boolean =>
    (where.campaignId === undefined || row.campaignId === where.campaignId) &&
    (where.id === undefined || row.id === where.id) &&
    matchesStatus(row.status, where.status);

  const users = (options?.users ?? []).map((user, index) => ({
    id: `user-${index + 1}`,
    ...user,
  }));
  const prisma = {
    marketingCampaign: {
      findMany: jest.fn().mockResolvedValue([campaignRow()]),
      findUnique: jest.fn().mockResolvedValue(campaignRow()),
      findFirst: jest.fn().mockResolvedValue({ id: CAMPAIGN_ID }),
      create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
        campaignRow(data),
      ),
      update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
        campaignRow(data),
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    marketingDelivery: {
      findMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
        deliveryRows
          .filter((row) => matchesDelivery(row, where))
          .map(({ id, phone }) => ({ id, phone })),
      ),
      createMany: jest.fn(
        async ({ data }: { data: Array<{ campaignId: string; phone: string }> }) => {
          for (const item of data) {
            deliveryRows.push({
              id: `d-${deliveryRows.length + 1}`,
              campaignId: item.campaignId,
              phone: item.phone,
              status: MarketingDeliveryStatus.pending,
              sentAt: null,
            });
          }
          return { count: data.length };
        },
      ),
      updateMany: jest.fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Partial<DeliveryRow>;
        }) => {
          let count = 0;
          for (const row of deliveryRows) {
            if (matchesDelivery(row, where)) {
              Object.assign(row, data);
              count += 1;
            }
          }
          return { count };
        },
      ),
      update: jest.fn(
        async ({ where, data }: { where: { id: string }; data: Partial<DeliveryRow> }) => {
          const row = deliveryRows.find((item) => item.id === where.id);
          if (row) Object.assign(row, data);
          return row;
        },
      ),
      count: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
        deliveryRows.filter((row) => matchesDelivery(row, where)).length,
      ),
    },
    user: {
      findMany: jest.fn().mockResolvedValue(users),
    },
    $queryRaw: jest.fn().mockResolvedValue([{ id: CAMPAIGN_ID }]),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(
    async (run: (client: typeof prisma) => unknown) => run(prisma),
  );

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
  return { service, prisma, whatsapp, logger, deliveryRows };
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
        ...NO_AUDIENCE_COLUMNS,
      },
    });
    expect(created.status).toBe('draft');
    expect(created.audience).toEqual({
      cityCode: null,
      cityName: null,
      minAge: null,
      maxAge: null,
    });
  });

  it('guarda la audiencia con la ciudad del catálogo DIVIPOLA y el rango de edad', async () => {
    const { service, prisma } = buildService();
    prisma.marketingCampaign.create.mockResolvedValue(
      campaignRow({
        audienceCityCode: '05001',
        audienceCityName: 'Medellín',
        audienceMinAge: 18,
        audienceMaxAge: 30,
      }),
    );

    const created = await service.create('user-admin', {
      title: 'Torneo de fin de semana',
      message: 'Inscribe tu equipo en la app.',
      bannerUrl: BANNER,
      audience: { cityCode: '05001', minAge: 18, maxAge: 30 },
    });

    expect(prisma.marketingCampaign.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        audienceCityCode: '05001',
        audienceCityName: 'Medellín',
        audienceMinAge: 18,
        audienceMaxAge: 30,
      }),
    });
    expect(created.audience).toEqual({
      cityCode: '05001',
      cityName: 'Medellín',
      minAge: 18,
      maxAge: 30,
    });
  });

  it('rechaza una ciudad fuera del catálogo o un rango de edad imposible', async () => {
    const { service, prisma } = buildService();
    const base = {
      title: 'Torneo de fin de semana',
      message: 'Inscribe tu equipo en la app.',
      bannerUrl: BANNER,
    };

    await expect(
      service.create('user-admin', { ...base, audience: { cityCode: '99999' } }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    await expect(
      service.create('user-admin', {
        ...base,
        audience: { minAge: 30, maxAge: 18 },
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    await expect(
      service.create('user-admin', {
        ...base,
        audience: { minAge: 10, maxAge: 20 },
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(prisma.marketingCampaign.create).not.toHaveBeenCalled();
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
    expect(prisma.marketingCampaign.updateMany).toHaveBeenCalledWith({
      where: { id: CAMPAIGN_ID, status: MarketingCampaignStatus.draft },
      data: { title: 'Nuevo título' },
    });

    prisma.marketingCampaign.findUnique.mockResolvedValue(
      campaignRow({ status: MarketingCampaignStatus.sent }),
    );
    await expect(
      service.update(CAMPAIGN_ID, { title: 'Tarde' }),
    ).rejects.toMatchObject({ status: 409, code: 'MARKETING_CAMPAIGN_LOCKED' });

    // Si el envío reclama la campaña entre la lectura y la escritura, el PATCH
    // tampoco la pisa.
    prisma.marketingCampaign.findUnique.mockResolvedValue(campaignRow());
    prisma.marketingCampaign.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.update(CAMPAIGN_ID, { title: 'Carrera' }),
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

    // Reclamo con bloqueo de fila: crea las entregas pendientes y marca
    // `sending`. Cada entrega renueva la concesión y se reclama en su propia
    // transacción con el mismo bloqueo, y el cierre abre la última.
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(4);
    expect(prisma.marketingCampaign.update).toHaveBeenNthCalledWith(1, {
      where: { id: CAMPAIGN_ID },
      data: expect.objectContaining({
        status: MarketingCampaignStatus.sending,
        recipients: 2,
        skippedCount: 3,
        truncated: false,
        dispatchLeaseId: expect.any(String),
        ...NO_AUDIENCE_COLUMNS,
      }),
    });
    expect(prisma.marketingDelivery.createMany).toHaveBeenCalledWith({
      data: [
        { campaignId: CAMPAIGN_ID, phone: '573001234567' },
        { campaignId: CAMPAIGN_ID, phone: '573112223344' },
      ],
      skipDuplicates: true,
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
    expect(prisma.marketingCampaign.update).toHaveBeenLastCalledWith({
      where: { id: CAMPAIGN_ID },
      data: expect.objectContaining({
        status: MarketingCampaignStatus.sent,
        recipients: 2,
        sentCount: 2,
        failedCount: 0,
        skippedCount: 3,
        sentAt: expect.any(Date),
        dispatchLeaseId: null,
        dispatchLeaseExpiresAt: null,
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
    expect(prisma.marketingCampaign.update).toHaveBeenLastCalledWith({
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
    expect(prisma.marketingCampaign.update).toHaveBeenLastCalledWith({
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
    raced.prisma.marketingCampaign.findUnique.mockResolvedValue(
      campaignRow({ status: MarketingCampaignStatus.sending }),
    );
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

    expect(noTemplate.prisma.$transaction).not.toHaveBeenCalled();
    expect(noWhatsapp.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('avisa cuando hay más clientes que el tope por envío', async () => {
    const { service, prisma } = buildService({
      maxRecipients: 1,
      users: [
        { profile: { phone: '3001234567' } },
        { profile: { phone: '3112223344' } },
      ],
    });

    const result = await service.send(CAMPAIGN_ID);

    expect(result).toMatchObject({ recipients: 1, sent: 1, truncated: true });
    // El truncamiento queda guardado para que `resume` lo conserve.
    expect(prisma.marketingCampaign.update).toHaveBeenNthCalledWith(1, {
      where: { id: CAMPAIGN_ID },
      data: expect.objectContaining({ truncated: true }),
    });
  });

  it('envía con la audiencia del cuerpo: ciudad y rango de edad', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-31T12:00:00.000Z'));
    try {
      const { service, prisma, whatsapp } = buildService({
        users: [{ profile: { phone: '3001234567' } }],
      });

      await service.send(CAMPAIGN_ID, {
        audience: { cityCode: '05001', minAge: 18, maxAge: 30 },
      });

      expect(prisma.marketingCampaign.update).toHaveBeenNthCalledWith(1, {
        where: { id: CAMPAIGN_ID },
        data: expect.objectContaining({
          status: MarketingCampaignStatus.sending,
          audienceCityCode: '05001',
          audienceCityName: 'Medellín',
          audienceMinAge: 18,
          audienceMaxAge: 30,
        }),
      });
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: 'active',
            profile: {
              is: {
                phone: { not: null },
                OR: [
                  { residenceCityCode: '05001' },
                  {
                    residenceCityCode: null,
                    residenceCity: { equals: 'Medellín', mode: 'insensitive' },
                  },
                ],
                birthDate: {
                  not: null,
                  lte: new Date('2008-12-31T00:00:00.000Z'),
                  gt: new Date('1995-12-31T00:00:00.000Z'),
                },
              },
            },
          },
        }),
      );
      expect(whatsapp.sendCampaignMessage).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('usa la audiencia guardada en la campaña si el envío no trae una', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-31T12:00:00.000Z'));
    try {
      const { service, prisma } = buildService({
        users: [{ profile: { phone: '3001234567' } }],
      });
      prisma.marketingCampaign.findUnique.mockResolvedValue(
        campaignRow({
          audienceCityCode: '11001',
          audienceCityName: 'Bogotá',
          audienceMinAge: 18,
          audienceMaxAge: null,
        }),
      );

      await service.send(CAMPAIGN_ID);

      expect(prisma.marketingCampaign.update).toHaveBeenNthCalledWith(1, {
        where: { id: CAMPAIGN_ID },
        data: expect.objectContaining({
          status: MarketingCampaignStatus.sending,
          audienceCityCode: '11001',
          audienceCityName: 'Bogotá',
          audienceMinAge: 18,
          audienceMaxAge: null,
        }),
      });
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            profile: {
              is: expect.objectContaining({
                birthDate: {
                  not: null,
                  lte: new Date('2008-12-31T00:00:00.000Z'),
                },
              }),
            },
          }),
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('un envío con audiencia inválida no reclama la campaña', async () => {
    const { service, prisma, whatsapp } = buildService();

    await expect(
      service.send(CAMPAIGN_ID, { audience: { cityCode: '99999' } }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(prisma.marketingCampaign.update).not.toHaveBeenCalled();
    expect(prisma.marketingDelivery.createMany).not.toHaveBeenCalled();
    expect(whatsapp.sendCampaignMessage).not.toHaveBeenCalled();
  });

  it('los teléfonos inválidos o repetidos no consumen el tope de destinatarios', async () => {
    const { service } = buildService({
      maxRecipients: 2,
      users: [
        { profile: { phone: '1012345678' } },
        { profile: { phone: '3001234567' } },
        { profile: { phone: '+57 300 123 4567' } },
        { profile: { phone: '3112223344' } },
      ],
    });

    const result = await service.preview();

    expect(result).toEqual({
      audience: { cityCode: null, cityName: null, minAge: null, maxAge: null },
      recipients: 2,
      skipped: 2,
      truncated: false,
      maxRecipients: 2,
    });
  });

  it('mide la audiencia con los mismos filtros del envío', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-31T12:00:00.000Z'));
    try {
      const { service, prisma } = buildService({
        maxRecipients: 2,
        users: [
          { profile: { phone: '3001234567' } },
          { profile: { phone: '3001234567' } },
          { profile: { phone: '1012345678' } },
        ],
      });

      const result = await service.preview({ audience: { minAge: 18 } });

      expect(result).toEqual({
        audience: { cityCode: null, cityName: null, minAge: 18, maxAge: null },
        recipients: 1,
        skipped: 2,
        truncated: false,
        maxRecipients: 2,
      });
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            profile: {
              is: expect.objectContaining({
                birthDate: {
                  not: null,
                  lte: new Date('2008-12-31T00:00:00.000Z'),
                },
              }),
            },
          }),
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('sin audiencia mide a todos los clientes con celular', async () => {
    const { service } = buildService({
      users: [{ profile: { phone: '3001234567' } }],
    });

    const result = await service.preview();

    expect(result).toEqual({
      audience: { cityCode: null, cityName: null, minAge: null, maxAge: null },
      recipients: 1,
      skipped: 0,
      truncated: false,
      maxRecipients: 50,
    });
  });

  it('la medición rechaza una audiencia inválida sin consultar clientes', async () => {
    const { service, prisma } = buildService();

    await expect(
      service.preview({ audience: { minAge: 30, maxAge: 18 } }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it('el 29 de febrero no desborda el límite de edad a marzo', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2028-02-29T12:00:00.000Z'));
    try {
      const { service, prisma } = buildService({
        users: [{ profile: { phone: '3001234567' } }],
      });

      await service.preview({ audience: { minAge: 18 } });

      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            profile: {
              is: expect.objectContaining({
                birthDate: {
                  not: null,
                  lte: new Date('2010-02-28T00:00:00.000Z'),
                },
              }),
            },
          }),
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('reanuda un envío interrumpido sin repetir a los ya entregados', async () => {
    const { service, prisma, whatsapp } = buildService({
      deliveries: [
        { phone: '573001234567', status: MarketingDeliveryStatus.sent },
        { phone: '573112223344', status: MarketingDeliveryStatus.pending },
        { phone: '573223334455', status: MarketingDeliveryStatus.sending },
      ],
    });
    prisma.marketingCampaign.findUnique.mockResolvedValue(
      campaignRow({
        status: MarketingCampaignStatus.sending,
        skippedCount: 4,
        truncated: true,
      }),
    );

    const result = await service.resume(CAMPAIGN_ID);

    // Solo el pendiente se reenvía; el entregado no se repite y el que quedó en
    // vuelo se cierra como fallido (resultado incierto, no se reenvía).
    expect(whatsapp.sendCampaignMessage).toHaveBeenCalledTimes(1);
    expect(whatsapp.sendCampaignMessage).toHaveBeenCalledWith(
      expect.objectContaining({ to: '573112223344' }),
    );
    // El truncamiento guardado al reclamar se conserva al reanudar.
    expect(result).toMatchObject({
      recipients: 3,
      sent: 2,
      failed: 1,
      skipped: 4,
      truncated: true,
    });
    expect(prisma.marketingCampaign.update).toHaveBeenLastCalledWith({
      where: { id: CAMPAIGN_ID },
      data: expect.objectContaining({
        status: MarketingCampaignStatus.sent,
        recipients: 3,
        sentCount: 2,
        failedCount: 1,
        skippedCount: 4,
        dispatchLeaseId: null,
        dispatchLeaseExpiresAt: null,
      }),
    });
  });

  it('solo reanuda campañas que quedaron en envío', async () => {
    const { service, prisma } = buildService();
    // La concesión solo se adquiere en `sending`: en un borrador no afecta filas.
    prisma.marketingCampaign.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.resume(CAMPAIGN_ID)).rejects.toMatchObject({
      status: 409,
      code: 'MARKETING_NOT_IN_PROGRESS',
    });
    expect(prisma.marketingDelivery.findMany).not.toHaveBeenCalled();
  });

  it('rechaza una concesión vigente y acepta una vencida', async () => {
    interface AcquireWhere {
      status?: MarketingCampaignStatus;
      OR?: Array<{ dispatchLeaseExpiresAt: null | { lt: Date } }>;
    }
    const lease = {
      status: MarketingCampaignStatus.sending,
      leaseId: 'otro-despacho' as string | null,
      expiresAt: new Date(Date.now() + 60_000),
    };
    const { service, prisma, whatsapp } = buildService({
      deliveries: [
        { phone: '573001234567', status: MarketingDeliveryStatus.pending },
      ],
    });
    prisma.marketingCampaign.findUnique.mockResolvedValue(
      campaignRow({ status: MarketingCampaignStatus.sending }),
    );
    // La adquisición evalúa el filtro real: si falta la condición de
    // vencimiento o se ignora el estado, la prueba falla.
    prisma.marketingCampaign.updateMany.mockImplementation(
      async ({
        where,
        data,
      }: {
        where: AcquireWhere;
        data: Record<string, unknown>;
      }) => {
        if (!where.OR) return { count: 1 };
        const free = where.OR.some((cond) => {
          const value = cond.dispatchLeaseExpiresAt;
          if (value === null) return lease.leaseId === null;
          return (
            lease.leaseId !== null &&
            lease.expiresAt.getTime() < value.lt.getTime()
          );
        });
        if (where.status !== lease.status || !free) return { count: 0 };
        lease.leaseId = data.dispatchLeaseId as string;
        lease.expiresAt = data.dispatchLeaseExpiresAt as Date;
        return { count: 1 };
      },
    );

    await expect(service.resume(CAMPAIGN_ID)).rejects.toMatchObject({
      status: 409,
      code: 'MARKETING_SEND_IN_PROGRESS',
    });
    expect(whatsapp.sendCampaignMessage).not.toHaveBeenCalled();
    expect(prisma.marketingCampaign.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: CAMPAIGN_ID,
          status: MarketingCampaignStatus.sending,
          OR: expect.arrayContaining([
            { dispatchLeaseExpiresAt: null },
            { dispatchLeaseExpiresAt: { lt: expect.any(Date) } },
          ]),
        }),
        data: expect.objectContaining({
          dispatchLeaseId: expect.any(String),
          dispatchLeaseExpiresAt: expect.any(Date),
        }),
      }),
    );

    // Concesión vencida: la reanudación la toma y envía el pendiente.
    lease.expiresAt = new Date(Date.now() - 60_000);
    const result = await service.resume(CAMPAIGN_ID);

    expect(whatsapp.sendCampaignMessage).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ recipients: 1, sent: 1, failed: 0 });
  });

  it('mantiene la campaña reanudable si quedan entregas pendientes', async () => {
    const { service, prisma } = buildService({
      deliveries: [
        { phone: '573001234567', status: MarketingDeliveryStatus.pending },
      ],
    });
    prisma.marketingCampaign.findUnique.mockResolvedValue(
      campaignRow({ status: MarketingCampaignStatus.sending }),
    );
    // La entrega no se pudo reclamar: sigue pendiente.
    prisma.marketingDelivery.updateMany.mockResolvedValueOnce({ count: 0 });

    const result = await service.resume(CAMPAIGN_ID);

    expect(result).toMatchObject({
      recipients: 1,
      sent: 0,
      failed: 0,
      truncated: false,
    });
    const calls = prisma.marketingCampaign.update.mock.calls;
    const finalCall = calls[calls.length - 1][0] as {
      data: Record<string, unknown>;
    };
    expect(finalCall.data).toMatchObject({
      status: MarketingCampaignStatus.sending,
      sentCount: 0,
      failedCount: 0,
      dispatchLeaseId: null,
      dispatchLeaseExpiresAt: null,
    });
    expect(finalCall.data).not.toHaveProperty('sentAt');
  });

  it('espera a los workers y conserva lo pendiente si falla la base', async () => {
    const { service, prisma, whatsapp } = buildService({
      deliveries: [
        { phone: '573001234567', status: MarketingDeliveryStatus.pending },
        { phone: '573112223344', status: MarketingDeliveryStatus.pending },
      ],
    });
    prisma.marketingCampaign.findUnique.mockResolvedValue(
      campaignRow({ status: MarketingCampaignStatus.sending }),
    );
    let releaseSend: (() => void) | undefined;
    const sendGate = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    let claimFailed: (() => void) | undefined;
    const claimFailure = new Promise<void>((resolve) => {
      claimFailed = resolve;
    });
    let sendStarted: (() => void) | undefined;
    const sendStart = new Promise<void>((resolve) => {
      sendStarted = resolve;
    });
    whatsapp.sendCampaignMessage.mockImplementation(
      async ({ to }: { to: string }) => {
        if (to === '573001234567') {
          sendStarted!();
          await sendGate;
        }
      },
    );
    const baseUpdateMany = (
      prisma.marketingDelivery.updateMany as jest.Mock
    ).getMockImplementation() as unknown as (args: {
      where: Record<string, unknown>;
      data: object;
    }) => Promise<{ count: number }>;
    prisma.marketingDelivery.updateMany.mockImplementation(
      async (args: {
        where: Record<string, unknown>;
        data: object;
      }): Promise<{ count: number }> => {
        if (
          args.where.id === 'd-2' &&
          args.where.status === MarketingDeliveryStatus.pending
        ) {
          claimFailed!();
          throw new Error('base caida');
        }
        return baseUpdateMany(args);
      },
    );

    let failure: unknown;
    const outcome = service.resume(CAMPAIGN_ID).then(
      () => null,
      (error: unknown) => {
        failure = error;
        return error;
      },
    );
    await claimFailure;
    await sendStart;
    // Deja que un rechazo con `Promise.all` llegue a `deliverCampaign` antes
    // de comprobar que el cierre no empezó.
    await new Promise<void>((resolve) => setImmediate(resolve));

    // El segundo reclamo falló, pero el cierre no puede empezar mientras el
    // primer envío sigue en vuelo.
    expect(prisma.marketingCampaign.update).not.toHaveBeenCalled();
    expect(whatsapp.sendCampaignMessage).toHaveBeenCalledTimes(1);

    releaseSend!();
    await outcome;

    expect(failure).toMatchObject({ message: 'base caida' });
    expect(whatsapp.sendCampaignMessage).toHaveBeenCalledTimes(1);
    expect(whatsapp.sendCampaignMessage).toHaveBeenCalledWith(
      expect.objectContaining({ to: '573001234567' }),
    );
    const calls = prisma.marketingCampaign.update.mock.calls;
    const finalUpdate = calls[calls.length - 1][0] as {
      data: Record<string, unknown>;
    };
    expect(finalUpdate.data).toMatchObject({
      status: MarketingCampaignStatus.sending,
      sentCount: 1,
      failedCount: 0,
      dispatchLeaseId: null,
      dispatchLeaseExpiresAt: null,
    });
  });

  it('no reclama ni envía si otro despacho tomó la concesión', async () => {
    const { service, prisma, whatsapp, deliveryRows } = buildService({
      deliveries: [
        { phone: '573001234567', status: MarketingDeliveryStatus.pending },
      ],
    });
    prisma.marketingCampaign.findUnique.mockResolvedValue(
      campaignRow({ status: MarketingCampaignStatus.sending }),
    );
    // La adquisición gana, pero antes del reclamo la concesión pertenece a
    // otro despacho: el `where` debe filtrar por el `dispatchLeaseId` propio.
    const otherLease = 'otro-despacho';
    prisma.marketingCampaign.updateMany.mockImplementation(
      async ({
        where,
      }: {
        where: Record<string, unknown>;
      }): Promise<{ count: number }> => {
        if (where.OR) return { count: 1 };
        // Si la consulta omitiera el filtro de concesión, dejaría reclamar.
        if (where.dispatchLeaseId === undefined) return { count: 1 };
        return where.dispatchLeaseId === otherLease
          ? { count: 1 }
          : { count: 0 };
      },
    );
    prisma.marketingCampaign.findFirst.mockResolvedValue(null);

    await expect(service.resume(CAMPAIGN_ID)).rejects.toMatchObject({
      status: 409,
      code: 'MARKETING_SEND_IN_PROGRESS',
    });
    expect(whatsapp.sendCampaignMessage).not.toHaveBeenCalled();
    expect(prisma.marketingDelivery.updateMany).not.toHaveBeenCalled();
    expect(deliveryRows[0].status).toBe(MarketingDeliveryStatus.pending);
  });

  it('si WhatsApp acepta el mensaje, un fallo al guardar sent solo reintenta la escritura', async () => {
    const { service, prisma, whatsapp, deliveryRows } = buildService({
      deliveries: [
        { phone: '573001234567', status: MarketingDeliveryStatus.pending },
      ],
    });
    prisma.marketingCampaign.findUnique.mockResolvedValue(
      campaignRow({ status: MarketingCampaignStatus.sending }),
    );
    const baseUpdateMany = (
      prisma.marketingDelivery.updateMany as jest.Mock
    ).getMockImplementation() as unknown as (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => Promise<{ count: number }>;
    let sentWrites = 0;
    prisma.marketingDelivery.updateMany.mockImplementation(
      async (args: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        if (args.data.status === MarketingDeliveryStatus.sent) {
          sentWrites += 1;
          if (sentWrites === 1) throw new Error('escritura caida');
        }
        return baseUpdateMany(args);
      },
    );

    const result = await service.resume(CAMPAIGN_ID);

    expect(whatsapp.sendCampaignMessage).toHaveBeenCalledTimes(1);
    expect(sentWrites).toBe(2);
    expect(deliveryRows[0].status).toBe(MarketingDeliveryStatus.sent);
    expect(result).toMatchObject({ recipients: 1, sent: 1, failed: 0 });
  });

  it('si falla dos veces guardar sent, deja la entrega en sending y propaga el error', async () => {
    const { service, prisma, whatsapp } = buildService({
      deliveries: [
        { phone: '573001234567', status: MarketingDeliveryStatus.pending },
      ],
    });
    prisma.marketingCampaign.findUnique.mockResolvedValue(
      campaignRow({ status: MarketingCampaignStatus.sending }),
    );
    const baseUpdateMany = (
      prisma.marketingDelivery.updateMany as jest.Mock
    ).getMockImplementation() as unknown as (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => Promise<{ count: number }>;
    let sentWrites = 0;
    prisma.marketingDelivery.updateMany.mockImplementation(
      async (args: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        if (args.data.status === MarketingDeliveryStatus.sent) {
          sentWrites += 1;
          throw new Error('disco lleno');
        }
        return baseUpdateMany(args);
      },
    );

    await expect(service.resume(CAMPAIGN_ID)).rejects.toThrow('disco lleno');

    expect(sentWrites).toBe(2);
    expect(whatsapp.sendCampaignMessage).toHaveBeenCalledTimes(1);
    // El cierre cuenta como fallida la entrega que quedó en vuelo.
    const calls = prisma.marketingCampaign.update.mock.calls;
    const finalUpdate = calls[calls.length - 1][0] as {
      data: Record<string, unknown>;
    };
    expect(finalUpdate.data).toMatchObject({
      status: MarketingCampaignStatus.failed,
      sentCount: 0,
      failedCount: 1,
    });
  });

  it('reconcilia la entrega si WhatsApp acepta después de que otro despacho la cerró', async () => {
    const { service, prisma, whatsapp, deliveryRows, logger } = buildService({
      deliveries: [
        { phone: '573001234567', status: MarketingDeliveryStatus.pending },
      ],
    });
    prisma.marketingCampaign.findUnique.mockResolvedValue(
      campaignRow({ status: MarketingCampaignStatus.sending }),
    );
    const baseUpdateMany = (
      prisma.marketingDelivery.updateMany as jest.Mock
    ).getMockImplementation() as unknown as (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => Promise<{ count: number }>;
    let closedByRecovery = false;
    prisma.marketingDelivery.updateMany.mockImplementation(
      async (args: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        if (
          args.where.id === 'd-1' &&
          args.where.status === MarketingDeliveryStatus.sending &&
          args.data.status === MarketingDeliveryStatus.sent &&
          !closedByRecovery
        ) {
          // Otro despacho reanudó la campaña tras vencer la concesión y cerró
          // la entrega como fallida antes de que este trabajador confirmara.
          deliveryRows[0].status = MarketingDeliveryStatus.failed;
          closedByRecovery = true;
          return { count: 0 };
        }
        return baseUpdateMany(args);
      },
    );

    prisma.marketingCampaign.findFirst.mockResolvedValueOnce(null);

    await expect(service.resume(CAMPAIGN_ID)).rejects.toMatchObject({
      status: 409,
      code: 'MARKETING_SEND_IN_PROGRESS',
    });

    expect(whatsapp.sendCampaignMessage).toHaveBeenCalledTimes(1);
    expect(deliveryRows[0].status).toBe(MarketingDeliveryStatus.sent);
    expect(logger.raw.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'marketing_delivery_sent_after_close',
        campaignId: CAMPAIGN_ID,
        deliveryId: 'd-1',
        to: '****4567',
      }),
      'marketing_delivery_sent_after_close',
    );
    // El cierre de este despacho no corre (perdió la concesión): la única
    // escritura de la campaña es la reconciliación de la entrega aceptada.
    expect(prisma.marketingCampaign.update).toHaveBeenCalledTimes(1);
    expect(prisma.marketingCampaign.update).toHaveBeenCalledWith({
      where: { id: CAMPAIGN_ID },
      data: {
        status: MarketingCampaignStatus.sent,
        recipients: 1,
        sentCount: 1,
        failedCount: 0,
        sentAt: expect.any(Date),
      },
    });
  });

  it('conserva la campaña en sending si otra entrega sigue en vuelo al reconciliar', async () => {
    const { service, prisma, deliveryRows } = buildService({
      deliveries: [
        { phone: '573001234567', status: MarketingDeliveryStatus.pending },
        { phone: '573112223344', status: MarketingDeliveryStatus.sending },
      ],
    });
    prisma.marketingCampaign.findUnique.mockResolvedValue(
      campaignRow({ status: MarketingCampaignStatus.sending }),
    );
    const baseUpdateMany = (
      prisma.marketingDelivery.updateMany as jest.Mock
    ).getMockImplementation() as unknown as (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => Promise<{ count: number }>;
    let closedByRecovery = false;
    prisma.marketingDelivery.updateMany.mockImplementation(
      async (args: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        if (
          args.where.id === 'd-1' &&
          args.where.status === MarketingDeliveryStatus.sending &&
          args.data.status === MarketingDeliveryStatus.sent &&
          !closedByRecovery
        ) {
          deliveryRows[0].status = MarketingDeliveryStatus.failed;
          closedByRecovery = true;
          return { count: 0 };
        }
        return baseUpdateMany(args);
      },
    );
    prisma.marketingCampaign.findFirst.mockResolvedValueOnce(null);

    await expect(service.resume(CAMPAIGN_ID)).rejects.toMatchObject({
      status: 409,
      code: 'MARKETING_SEND_IN_PROGRESS',
    });

    expect(deliveryRows[0].status).toBe(MarketingDeliveryStatus.sent);
    expect(deliveryRows[1].status).toBe(MarketingDeliveryStatus.sending);
    expect(prisma.marketingCampaign.update).toHaveBeenCalledTimes(1);
    expect(prisma.marketingCampaign.update).toHaveBeenCalledWith({
      where: { id: CAMPAIGN_ID },
      data: {
        status: MarketingCampaignStatus.sending,
        recipients: 2,
        sentCount: 1,
        failedCount: 0,
      },
    });
  });

  it('reparte las entregas sin duplicar con tres pendientes y concurrencia dos', async () => {
    const { service, prisma, whatsapp } = buildService({
      deliveries: [
        { phone: '573001234567', status: MarketingDeliveryStatus.pending },
        { phone: '573112223344', status: MarketingDeliveryStatus.pending },
        { phone: '573223334455', status: MarketingDeliveryStatus.pending },
      ],
    });
    prisma.marketingCampaign.findUnique.mockResolvedValue(
      campaignRow({ status: MarketingCampaignStatus.sending }),
    );

    const result = await service.resume(CAMPAIGN_ID);

    const sentPhones = whatsapp.sendCampaignMessage.mock.calls
      .map(([message]) => (message as { to: string }).to)
      .sort();
    expect(sentPhones).toEqual([
      '573001234567',
      '573112223344',
      '573223334455',
    ]);
    expect(result).toMatchObject({ recipients: 3, sent: 3, failed: 0 });
  });

  it('no finaliza si otro despacho tomó la concesión', async () => {
    const { service, prisma } = buildService({
      deliveries: [
        { phone: '573001234567', status: MarketingDeliveryStatus.pending },
      ],
    });
    prisma.marketingCampaign.findUnique.mockResolvedValue(
      campaignRow({ status: MarketingCampaignStatus.sending }),
    );
    // El despacho perdió la concesión antes de cerrar la campaña.
    prisma.marketingCampaign.findFirst.mockResolvedValue(null);

    await expect(service.resume(CAMPAIGN_ID)).rejects.toMatchObject({
      status: 409,
      code: 'MARKETING_SEND_IN_PROGRESS',
    });
    expect(prisma.marketingCampaign.update).not.toHaveBeenCalled();
    for (const [arg] of prisma.marketingCampaign.updateMany.mock.calls) {
      expect(arg.data).not.toHaveProperty('status');
    }
  });
});
