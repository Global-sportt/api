import { Injectable } from '@nestjs/common';
import {
  MarketingCampaignStatus,
  UserStatus,
  type MarketingCampaign,
  type Prisma,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import { isStoredMediaUrl } from '@/common/media/media-url';
import { normalizeColombianMobile } from '@/common/phone/phone-number';
import { maskPhoneSuffix } from '@/common/privacy/mask-phone';
import { AppConfigService } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';
import { WhatsAppService } from '@/modules/auth/services/whatsapp.service';
import type {
  CreateMarketingCampaignDto,
  UpdateMarketingCampaignDto,
} from './dto/marketing-campaign.dto';
import type {
  MarketingCampaignResponse,
  MarketingSendResult,
} from './marketing.types';

const MAX_LISTED = 50;

/**
 * Marketing del Maestro: plantillas publicitarias que se envían por WhatsApp a
 * los clientes registrados.
 *
 * La campaña guarda el título, el mensaje y el banner; el envío usa la
 * plantilla aprobada de WhatsApp (banner como cabecera de imagen y título y
 * mensaje como variables del cuerpo). Un envío no se repite: la campaña pasa de
 * `draft` a `sending` con una actualización condicional y solo entonces se
 * despacha a los destinatarios.
 */
@Injectable()
export class MarketingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsapp: WhatsAppService,
    private readonly config: AppConfigService,
    private readonly logger: AppLogger,
  ) {}

  async list(): Promise<MarketingCampaignResponse[]> {
    const rows = await this.prisma.marketingCampaign.findMany({
      orderBy: { createdAt: 'desc' },
      take: MAX_LISTED,
    });
    return rows.map(toResponse);
  }

  async get(campaignId: string): Promise<MarketingCampaignResponse> {
    return toResponse(await this.findOrFail(campaignId));
  }

  async create(
    actorId: string,
    dto: CreateMarketingCampaignDto,
  ): Promise<MarketingCampaignResponse> {
    const row = await this.prisma.marketingCampaign.create({
      data: {
        title: dto.title.trim(),
        message: dto.message.trim(),
        bannerUrl: this.assertBannerUrl(dto.bannerUrl),
        createdByUserId: actorId,
      },
    });
    return toResponse(row);
  }

  async update(
    campaignId: string,
    dto: UpdateMarketingCampaignDto,
  ): Promise<MarketingCampaignResponse> {
    const current = await this.findOrFail(campaignId);
    if (current.status !== MarketingCampaignStatus.draft) {
      throw new AppError(
        409,
        'MARKETING_CAMPAIGN_LOCKED',
        'La campaña ya se envió o está en envío; no se puede editar.',
      );
    }

    const data: Prisma.MarketingCampaignUpdateInput = {};
    if (dto.title !== undefined) data.title = dto.title.trim();
    if (dto.message !== undefined) data.message = dto.message.trim();
    if (dto.bannerUrl !== undefined) {
      data.bannerUrl = this.assertBannerUrl(dto.bannerUrl);
    }
    if (Object.keys(data).length === 0) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Indica al menos un campo para actualizar: title, message o bannerUrl.',
      );
    }

    const updated = await this.prisma.marketingCampaign.update({
      where: { id: campaignId },
      data,
    });
    return toResponse(updated);
  }

  async send(campaignId: string): Promise<MarketingSendResult> {
    const campaign = await this.findOrFail(campaignId);
    this.assertCanSend();
    if (campaign.status !== MarketingCampaignStatus.draft) {
      throw new AppError(
        409,
        'MARKETING_ALREADY_SENT',
        'La campaña ya se envió o está en envío.',
      );
    }

    // Solo un envío gana el paso a `sending`: dos peticiones simultáneas no
    // pueden despachar la misma campaña dos veces.
    const claimed = await this.prisma.marketingCampaign.updateMany({
      where: { id: campaignId, status: MarketingCampaignStatus.draft },
      data: { status: MarketingCampaignStatus.sending },
    });
    if (claimed.count !== 1) {
      throw new AppError(
        409,
        'MARKETING_ALREADY_SENT',
        'La campaña ya se envió o está en envío.',
      );
    }

    try {
      const limit = this.config.env.MARKETING_MAX_RECIPIENTS;
      const { phones, skipped, truncated } = await this.recipients(limit);
      const { sent, failed } = await this.dispatch(campaign, phones);
      const updated = await this.prisma.marketingCampaign.update({
        where: { id: campaignId },
        data: {
          status:
            sent > 0
              ? MarketingCampaignStatus.sent
              : MarketingCampaignStatus.failed,
          recipients: phones.length,
          sentCount: sent,
          failedCount: failed,
          skippedCount: skipped,
          sentAt: new Date(),
        },
      });
      this.logger.raw.info(
        {
          event: 'marketing_campaign_sent',
          campaignId,
          recipients: phones.length,
          sent,
          failed,
          skipped,
          truncated,
        },
        'marketing_campaign_sent',
      );
      return {
        campaign: toResponse(updated),
        recipients: phones.length,
        sent,
        failed,
        skipped,
        truncated,
      };
    } catch (error) {
      await this.prisma.marketingCampaign
        .updateMany({
          where: { id: campaignId, status: MarketingCampaignStatus.sending },
          data: { status: MarketingCampaignStatus.failed, sentAt: new Date() },
        })
        .catch(() => undefined);
      throw error;
    }
  }

  /** Entrega la campaña con concurrencia acotada; un fallo no corta el resto. */
  private async dispatch(
    campaign: MarketingCampaign,
    phones: readonly string[],
  ): Promise<{ sent: number; failed: number }> {
    const concurrency = Math.min(
      this.config.env.MARKETING_SEND_CONCURRENCY,
      phones.length,
    );
    let sent = 0;
    let failed = 0;
    let cursor = 0;

    const worker = async (): Promise<void> => {
      while (cursor < phones.length) {
        const phone = phones[cursor];
        cursor += 1;
        try {
          await this.whatsapp.sendCampaignMessage({
            to: phone,
            title: campaign.title,
            message: campaign.message,
            bannerUrl: campaign.bannerUrl,
          });
          sent += 1;
        } catch (error) {
          failed += 1;
          // El celular se registra enmascarado y el mensaje nunca.
          this.logger.raw.warn(
            {
              event: 'marketing_delivery_failed',
              campaignId: campaign.id,
              to: maskPhoneSuffix(phone),
              err: error,
            },
            'marketing_delivery_failed',
          );
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    return { sent, failed };
  }

  /**
   * Clientes registrados con celular: usuarios activos con teléfono en su
   * perfil. Los números inválidos o repetidos se cuentan como omitidos.
   */
  private async recipients(limit: number): Promise<{
    phones: string[];
    skipped: number;
    truncated: boolean;
  }> {
    const users = await this.prisma.user.findMany({
      where: {
        status: UserStatus.active,
        profile: { is: { phone: { not: null } } },
      },
      select: { profile: { select: { phone: true } } },
      orderBy: { createdAt: 'asc' },
      take: limit + 1,
    });

    const truncated = users.length > limit;
    const selected = truncated ? users.slice(0, limit) : users;
    const seen = new Set<string>();
    const phones: string[] = [];
    let skipped = 0;

    for (const user of selected) {
      const phone = normalizeColombianMobile(user.profile?.phone);
      if (!phone || seen.has(phone)) {
        skipped += 1;
        continue;
      }
      seen.add(phone);
      phones.push(phone);
    }

    return { phones, skipped, truncated };
  }

  private assertCanSend(): void {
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
  }

  private assertBannerUrl(raw: string): string {
    const url = raw.trim();
    if (!isStoredMediaUrl(url, this.config.r2Config?.publicBaseUrl)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'bannerUrl debe ser una URL https del dominio de imágenes configurado.',
        [{ field: 'bannerUrl', constraints: ['isConfiguredDomain'] }],
      );
    }
    return url;
  }

  private async findOrFail(campaignId: string): Promise<MarketingCampaign> {
    const campaign = await this.prisma.marketingCampaign.findUnique({
      where: { id: campaignId },
    });
    if (!campaign) {
      throw new AppError(
        404,
        'MARKETING_CAMPAIGN_NOT_FOUND',
        'La campaña no existe.',
      );
    }
    return campaign;
  }
}

function toResponse(row: MarketingCampaign): MarketingCampaignResponse {
  return {
    id: row.id,
    title: row.title,
    message: row.message,
    bannerUrl: row.bannerUrl,
    status: row.status,
    recipients: row.recipients,
    sent: row.sentCount,
    failed: row.failedCount,
    skipped: row.skippedCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
  };
}
