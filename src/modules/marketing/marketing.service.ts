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
import { residenceCities } from '@/modules/auth/residence-catalog';
import type {
  CreateMarketingCampaignDto,
  MarketingAudienceDto,
  PreviewMarketingAudienceDto,
  SendMarketingCampaignDto,
  UpdateMarketingCampaignDto,
} from './dto/marketing-campaign.dto';
import type {
  MarketingAudience,
  MarketingAudiencePreview,
  MarketingCampaignResponse,
  MarketingSendResult,
} from './marketing.types';

const MAX_LISTED = 50;
const MIN_AGE = 13;
const MAX_AGE = 100;

/** Audiencia sin filtros: todos los clientes registrados con celular. */
const ALL_CLIENTS: MarketingAudience = {
  cityCode: null,
  cityName: null,
  minAge: null,
  maxAge: null,
};

const CITIES_BY_CODE = new Map(
  residenceCities.map((city) => [city.code, city]),
);

/**
 * Marketing del Maestro: plantillas publicitarias que se envían por WhatsApp a
 * los clientes registrados.
 *
 * La campaña guarda el título, el mensaje, el banner y la audiencia (ciudad y
 * rango de edad, ambos opcionales); el envío usa la plantilla aprobada de
 * WhatsApp (banner como cabecera de imagen y título y mensaje como variables
 * del cuerpo). Un envío no se repite: la campaña pasa de `draft` a `sending`
 * con una actualización condicional y solo entonces se despacha a los
 * destinatarios.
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
    const audience = resolveAudience(dto.audience, ALL_CLIENTS);
    const row = await this.prisma.marketingCampaign.create({
      data: {
        title: dto.title.trim(),
        message: dto.message.trim(),
        bannerUrl: this.assertBannerUrl(dto.bannerUrl),
        createdByUserId: actorId,
        ...audienceColumns(audience),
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
    if (dto.audience !== undefined) {
      // La audiencia se reemplaza completa: nulo limpia el filtro.
      Object.assign(data, audienceColumns(resolveAudience(dto.audience, ALL_CLIENTS)));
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

  async send(
    campaignId: string,
    dto: SendMarketingCampaignDto = {},
  ): Promise<MarketingSendResult> {
    const campaign = await this.findOrFail(campaignId);
    this.assertCanSend();
    if (campaign.status !== MarketingCampaignStatus.draft) throw alreadySent();

    // Si el envío trae audiencia, sustituye a la guardada y se persiste.
    const audience = resolveAudience(dto.audience, audienceOf(campaign));

    // Solo un envío gana el paso a `sending`: dos peticiones simultáneas no
    // pueden despachar la misma campaña dos veces.
    const claimed = await this.prisma.marketingCampaign.updateMany({
      where: { id: campaignId, status: MarketingCampaignStatus.draft },
      data: {
        status: MarketingCampaignStatus.sending,
        ...audienceColumns(audience),
      },
    });
    if (claimed.count !== 1) throw alreadySent();

    try {
      const { phones, skipped, truncated } = await this.recipients(
        this.config.env.MARKETING_MAX_RECIPIENTS,
        audience,
      );
      const { sent, failed } = await this.dispatch(campaign, phones);
      return await this.finishSend(campaignId, {
        recipients: phones.length,
        sent,
        failed,
        skipped,
        truncated,
      });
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

  /** Guarda el resultado del envío, lo registra y devuelve la respuesta. */
  private async finishSend(
    campaignId: string,
    totals: {
      recipients: number;
      sent: number;
      failed: number;
      skipped: number;
      truncated: boolean;
    },
  ): Promise<MarketingSendResult> {
    const { recipients, sent, failed, skipped, truncated } = totals;
    const updated = await this.prisma.marketingCampaign.update({
      where: { id: campaignId },
      data: {
        status:
          sent > 0
            ? MarketingCampaignStatus.sent
            : MarketingCampaignStatus.failed,
        recipients,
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
        recipients,
        sent,
        failed,
        skipped,
        truncated,
      },
      'marketing_campaign_sent',
    );
    return {
      campaign: toResponse(updated),
      recipients,
      sent,
      failed,
      skipped,
      truncated,
    };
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
   * perfil que cumplen la audiencia (ciudad y rango de edad). Los números
   * inválidos o repetidos se cuentan como omitidos.
   */
  private async recipients(
    limit: number,
    audience: MarketingAudience,
  ): Promise<{
    phones: string[];
    skipped: number;
    truncated: boolean;
  }> {
    const users = await this.prisma.user.findMany({
      where: audienceWhere(audience, new Date()),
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

  /**
   * Cuántos clientes recibirían una campaña con la audiencia indicada.
   *
   * Usa la misma consulta que el envío, así que el número coincide con lo que
   * pasaría si se enviara ahora (incluidos los omitidos y el tope).
   */
  async preview(dto: PreviewMarketingAudienceDto = {}): Promise<MarketingAudiencePreview> {
    const audience = resolveAudience(dto.audience, ALL_CLIENTS);
    const maxRecipients = this.config.env.MARKETING_MAX_RECIPIENTS;
    const { phones, skipped, truncated } = await this.recipients(
      maxRecipients,
      audience,
    );

    return {
      audience,
      recipients: phones.length,
      skipped,
      truncated,
      maxRecipients,
    };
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
    audience: audienceOf(row),
    recipients: row.recipients,
    sent: row.sentCount,
    failed: row.failedCount,
    skipped: row.skippedCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
  };
}

function alreadySent(): AppError {
  return new AppError(
    409,
    'MARKETING_ALREADY_SENT',
    'La campaña ya se envió o está en envío.',
  );
}

function audienceOf(row: MarketingCampaign): MarketingAudience {
  return {
    cityCode: row.audienceCityCode ?? null,
    cityName: row.audienceCityName ?? null,
    minAge: row.audienceMinAge ?? null,
    maxAge: row.audienceMaxAge ?? null,
  };
}

/**
 * Valida la audiencia recibida y resuelve el nombre de la ciudad con el
 * catálogo DIVIPOLA. Si no viene audiencia se conserva la de respaldo.
 */
function resolveAudience(
  input: MarketingAudienceDto | undefined,
  fallback: MarketingAudience,
): MarketingAudience {
  if (!input) return fallback;

  const cityCode = input.cityCode ?? null;
  const city = cityCode ? CITIES_BY_CODE.get(cityCode) : null;
  if (cityCode && !city) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `cityCode ${cityCode} no existe en el catálogo DIVIPOLA.`,
      [{ field: 'audience.cityCode', constraints: ['isResidenceCity'] }],
    );
  }

  const minAge = input.minAge ?? null;
  const maxAge = input.maxAge ?? null;
  if (minAge !== null && (minAge < MIN_AGE || minAge > MAX_AGE)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `minAge debe estar entre ${MIN_AGE} y ${MAX_AGE}.`,
      [{ field: 'audience.minAge', constraints: ['min', 'max'] }],
    );
  }
  if (maxAge !== null && (maxAge < MIN_AGE || maxAge > MAX_AGE)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `maxAge debe estar entre ${MIN_AGE} y ${MAX_AGE}.`,
      [{ field: 'audience.maxAge', constraints: ['min', 'max'] }],
    );
  }
  if (minAge !== null && maxAge !== null && minAge > maxAge) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'La edad mínima no puede superar la edad máxima.',
      [{ field: 'audience.minAge', constraints: ['maxAge'] }],
    );
  }

  return {
    cityCode,
    cityName: city?.name ?? null,
    minAge,
    maxAge,
  };
}

function audienceColumns(audience: MarketingAudience) {
  return {
    audienceCityCode: audience.cityCode,
    audienceCityName: audience.cityName,
    audienceMinAge: audience.minAge,
    audienceMaxAge: audience.maxAge,
  };
}

/**
 * Filtro de clientes de la audiencia.
 *
 * La ciudad se compara por código DIVIPOLA del perfil; si el perfil no trae
 * código (cuentas antiguas u OAuth) se acepta el nombre de la ciudad sin
 * distinguir mayúsculas. El rango de edad exige fecha de nacimiento y usa el
 * día UTC actual: `edad >= minAge` y `edad <= maxAge`.
 */
function audienceWhere(
  audience: MarketingAudience,
  now: Date,
): Prisma.UserWhereInput {
  const profile: Prisma.ProfileWhereInput = { phone: { not: null } };

  if (audience.cityCode && audience.cityName) {
    profile.OR = [
      { residenceCityCode: audience.cityCode },
      {
        residenceCityCode: null,
        residenceCity: { equals: audience.cityName, mode: 'insensitive' },
      },
    ];
  }

  const birthDate = birthDateFilter(audience.minAge, audience.maxAge, now);
  if (birthDate) profile.birthDate = birthDate;

  return { status: UserStatus.active, profile: { is: profile } };
}

function birthDateFilter(
  minAge: number | null,
  maxAge: number | null,
  now: Date,
): Prisma.DateTimeNullableFilter | null {
  if (minAge === null && maxAge === null) return null;

  const today = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const filter: Prisma.DateTimeNullableFilter = { not: null };

  // Tener al menos `minAge` hoy es haber nacido en o antes de ese día.
  if (minAge !== null) filter.lte = subtractYears(today, minAge);
  // Tener como máximo `maxAge` hoy es haber nacido después del día en que
  // cumpliría `maxAge + 1`.
  if (maxAge !== null) filter.gt = subtractYears(today, maxAge + 1);

  return filter;
}

function subtractYears(day: Date, years: number): Date {
  return new Date(
    Date.UTC(day.getUTCFullYear() - years, day.getUTCMonth(), day.getUTCDate()),
  );
}
