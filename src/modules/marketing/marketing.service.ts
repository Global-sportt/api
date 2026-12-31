import { Injectable } from '@nestjs/common';
import {
  MarketingCampaignStatus,
  MarketingDeliveryStatus,
  UserStatus,
  type MarketingCampaign,
  type Prisma,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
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
/**
 * Vigencia de la concesión exclusiva del despacho. Se renueva antes de cada
 * entrega; si el proceso muere, expira y `resume` puede tomar la concesión.
 */
const DISPATCH_LEASE_MS = 2 * 60_000;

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
        bannerUrl: assertBannerUrl(
          dto.bannerUrl,
          this.config.r2Config?.publicBaseUrl,
        ),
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
    if (current.status !== MarketingCampaignStatus.draft) throw locked();

    const data: Prisma.MarketingCampaignUpdateManyMutationInput = {};
    if (dto.title !== undefined) data.title = dto.title.trim();
    if (dto.message !== undefined) data.message = dto.message.trim();
    if (dto.bannerUrl !== undefined) {
      data.bannerUrl = assertBannerUrl(
        dto.bannerUrl,
        this.config.r2Config?.publicBaseUrl,
      );
    }
    if (dto.audience !== undefined) {
      // La audiencia se reemplaza completa: nulo limpia el filtro.
      Object.assign(
        data,
        audienceColumns(resolveAudience(dto.audience, ALL_CLIENTS)),
      );
    }
    if (Object.keys(data).length === 0) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Indica al menos un campo para actualizar: title, message o bannerUrl.',
      );
    }

    // La escritura también exige `draft`: si el envío reclamó la campaña entre
    // la lectura y la escritura, no se pisa una campaña que ya salió.
    const stored = await this.prisma.marketingCampaign.updateMany({
      where: { id: campaignId, status: MarketingCampaignStatus.draft },
      data,
    });
    if (stored.count !== 1) throw locked();
    return toResponse(await this.findOrFail(campaignId));
  }

  async send(
    campaignId: string,
    dto: SendMarketingCampaignDto = {},
  ): Promise<MarketingSendResult> {
    assertCanSend(this.config);
    const leaseId = randomUUID();
    const started = await this.startSend(campaignId, dto, leaseId);
    return this.deliverCampaign(
      started.campaign,
      leaseId,
      started.skipped,
      started.truncated,
    );
  }

  /**
   * Reanuda un envío interrumpido (el proceso cayó en `sending`): toma la
   * concesión de despacho si está libre o vencida, despacha solo los
   * destinatarios `pending` y no repite a los ya `sent`. Las entregas que
   * quedaron en `sending` se cierran como `failed` y no se reenvían.
   */
  async resume(campaignId: string): Promise<MarketingSendResult> {
    assertCanSend(this.config);
    const leaseId = randomUUID();
    if (!(await acquireLease(this.prisma, campaignId, leaseId))) {
      const current = await this.findOrFail(campaignId);
      if (current.status !== MarketingCampaignStatus.sending) {
        throw notInProgress();
      }
      throw sendInProgress();
    }
    const campaign = await this.findOrFail(campaignId);
    return this.deliverCampaign(
      campaign,
      leaseId,
      campaign.skippedCount,
      campaign.truncated,
    );
  }

  /**
   * Reclama la campaña con bloqueo de fila: lee la versión vigente, fija la
   * audiencia y crea las entregas pendientes. Un PATCH confirmado justo antes
   * del claim no se pisa ni deja contenido viejo en el despacho.
   */
  private async startSend(
    campaignId: string,
    dto: SendMarketingCampaignDto,
    leaseId: string,
  ): Promise<{
    campaign: MarketingCampaign;
    skipped: number;
    truncated: boolean;
  }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "marketing_campaigns" WHERE "id" = ${campaignId}::uuid FOR UPDATE`;
      const campaign = await tx.marketingCampaign.findUnique({
        where: { id: campaignId },
      });
      if (!campaign) throw campaignNotFound();
      if (campaign.status !== MarketingCampaignStatus.draft) {
        throw alreadySent();
      }
      const audience = resolveAudience(dto.audience, audienceOf(campaign));
      const { phones, skipped, truncated } = await resolveRecipients(
        tx,
        this.config.env.MARKETING_MAX_RECIPIENTS,
        audience,
      );
      if (phones.length > 0) {
        await tx.marketingDelivery.createMany({
          data: phones.map((phone) => ({ campaignId, phone })),
          skipDuplicates: true,
        });
      }
      const updated = await tx.marketingCampaign.update({
        where: { id: campaignId },
        data: {
          status: MarketingCampaignStatus.sending,
          ...audienceColumns(audience),
          recipients: phones.length,
          sentCount: 0,
          failedCount: 0,
          skippedCount: skipped,
          truncated,
          sentAt: null,
          dispatchLeaseId: leaseId,
          dispatchLeaseExpiresAt: new Date(Date.now() + DISPATCH_LEASE_MS),
        },
      });
      return { campaign: updated, skipped, truncated };
    });
  }

  private async deliverCampaign(
    campaign: MarketingCampaign,
    leaseId: string,
    skipped: number,
    truncated: boolean,
  ): Promise<MarketingSendResult> {
    try {
      await this.dispatchPending(campaign, leaseId);
    } catch (error) {
      await this.finishSend(campaign.id, leaseId, skipped, truncated).catch(
        () => undefined,
      );
      throw error;
    }
    return this.finishSend(campaign.id, leaseId, skipped, truncated);
  }

  /**
   * Despacha las entregas `pending` con concurrencia acotada bajo la concesión
   * exclusiva. Cada entrega se reclama con una escritura condicional y solo se
   * cierra si sigue en `sending`: un despacho que perdió la concesión deja de
   * trabajar y no pisa lo que otro haya cerrado. Un fallo no corta el resto.
   */
  private async dispatchPending(
    campaign: MarketingCampaign,
    leaseId: string,
  ): Promise<void> {
    const pending = await this.prisma.marketingDelivery.findMany({
      where: {
        campaignId: campaign.id,
        status: MarketingDeliveryStatus.pending,
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, phone: true },
    });
    const concurrency = Math.min(
      this.config.env.MARKETING_SEND_CONCURRENCY,
      pending.length,
    );
    let cursor = 0;

    const worker = async (): Promise<void> => {
      while (cursor < pending.length) {
        // La entrega y el cursor se reservan de forma síncrona antes del
        // primer `await`: dos workers nunca leen el mismo índice ni obtienen
        // `undefined` con una sola entrega restante.
        const delivery = pending[cursor];
        cursor += 1;
        // La concesión se renueva y la entrega se reclama en una transacción
        // corta con la fila de la campaña bloqueada: si otro despacho tomó la
        // concesión (porque expiró), este worker se detiene sin enviar.
        const outcome = await deliverOne(
          this.prisma,
          this.whatsapp,
          this.logger,
          campaign,
          leaseId,
          delivery,
        );
        if (outcome === 'lease_lost') return;
      }
    };

    // Se esperan todos los workers antes de cerrar: un rechazo temprano de
    // `Promise.all` dejaría entregas activas sin resultado conocido.
    const results = await Promise.allSettled(
      Array.from({ length: concurrency }, () => worker()),
    );
    const failure = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (failure) throw failure.reason;
  }

  /**
   * Cierra las entregas que quedaron en vuelo (resultado incierto), agrega los
   * contadores desde las entregas guardadas y decide el estado: si aún quedan
   * `pending` la campaña sigue en `sending` (reanudable) y se libera la
   * concesión; si no, pasa a `sent` o `failed`.
   *
   * Todo ocurre en una transacción con la fila de la campaña bloqueada
   * (`FOR UPDATE`): dueño, cierre de entregas, conteos y campaña son atómicos,
   * así que un despacho que perdió la concesión no deja estados parciales.
   */
  private async finishSend(
    campaignId: string,
    leaseId: string,
    skipped: number,
    truncated: boolean,
  ): Promise<MarketingSendResult> {
    const finished = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "marketing_campaigns" WHERE "id" = ${campaignId}::uuid FOR UPDATE`;
      const owned = await tx.marketingCampaign.findFirst({
        where: { id: campaignId, dispatchLeaseId: leaseId },
        select: { id: true },
      });
      if (!owned) throw sendInProgress();

      await tx.marketingDelivery.updateMany({
        where: { campaignId, status: MarketingDeliveryStatus.sending },
        data: { status: MarketingDeliveryStatus.failed },
      });
      const { recipients, pending, sending, sent, failed } =
        await deliveryCounts(tx, campaignId);

      const status = campaignStatusFor({ pending, sending, sent });
      const updated = await tx.marketingCampaign.update({
        where: { id: campaignId },
        data: {
          status,
          recipients,
          sentCount: sent,
          failedCount: failed,
          skippedCount: skipped,
          ...(status === MarketingCampaignStatus.sending
            ? {}
            : { sentAt: new Date() }),
          dispatchLeaseId: null,
          dispatchLeaseExpiresAt: null,
        },
      });
      return { updated, status, recipients, pending, sent, failed };
    });

    this.logger.raw.info(
      {
        event: 'marketing_campaign_sent',
        campaignId,
        status: finished.status,
        recipients: finished.recipients,
        sent: finished.sent,
        failed: finished.failed,
        skipped,
        truncated,
        pending: finished.pending,
      },
      'marketing_campaign_sent',
    );
    return {
      campaign: toResponse(finished.updated),
      recipients: finished.recipients,
      sent: finished.sent,
      failed: finished.failed,
      skipped,
      truncated,
    };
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
    const { phones, skipped, truncated } = await resolveRecipients(
      this.prisma,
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

  private async findOrFail(campaignId: string): Promise<MarketingCampaign> {
    const campaign = await this.prisma.marketingCampaign.findUnique({
      where: { id: campaignId },
    });
    if (!campaign) throw campaignNotFound();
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

function locked(): AppError {
  return new AppError(
    409,
    'MARKETING_CAMPAIGN_LOCKED',
    'La campaña ya se envió o está en envío; no se puede editar.',
  );
}

function notInProgress(): AppError {
  return new AppError(
    409,
    'MARKETING_NOT_IN_PROGRESS',
    'La campaña no tiene un envío en curso que reanudar.',
  );
}

function sendInProgress(): AppError {
  return new AppError(
    409,
    'MARKETING_SEND_IN_PROGRESS',
    'El envío de la campaña sigue en curso; espera a que termine o a que expire la concesión.',
  );
}

function assertCanSend(config: AppConfigService): void {
  const whatsapp = config.whatsapp;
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

/** Toma la concesión de despacho de la campaña si está libre o vencida. */
async function acquireLease(
  prisma: PrismaService,
  campaignId: string,
  leaseId: string,
): Promise<boolean> {
  const acquired = await prisma.marketingCampaign.updateMany({
    where: {
      id: campaignId,
      status: MarketingCampaignStatus.sending,
      OR: [
        { dispatchLeaseExpiresAt: null },
        { dispatchLeaseExpiresAt: { lt: new Date() } },
      ],
    },
    data: {
      dispatchLeaseId: leaseId,
      dispatchLeaseExpiresAt: new Date(Date.now() + DISPATCH_LEASE_MS),
    },
  });
  return acquired.count === 1;
}

function campaignNotFound(): AppError {
  return new AppError(
    404,
    'MARKETING_CAMPAIGN_NOT_FOUND',
    'La campaña no existe.',
  );
}

function assertBannerUrl(raw: string, mediaBaseUrl: string | undefined): string {
  const url = raw.trim();
  if (!isStoredMediaUrl(url, mediaBaseUrl)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'bannerUrl debe ser una URL https del dominio de imágenes configurado.',
      [{ field: 'bannerUrl', constraints: ['isConfiguredDomain'] }],
    );
  }
  return url;
}

type DeliveryOutcome = 'done' | 'lease_lost';
type DeliveryClaim = 'claimed' | 'lease_lost' | 'not_pending';

/**
 * Renueva la concesión y reclama la entrega en una sola transacción con la
 * fila de la campaña bloqueada (`FOR UPDATE`). Si la concesión ya no es de
 * este despacho devuelve `lease_lost` sin tocar la entrega.
 */
async function claimDelivery(
  prisma: PrismaService,
  campaignId: string,
  leaseId: string,
  deliveryId: string,
): Promise<DeliveryClaim> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "marketing_campaigns" WHERE "id" = ${campaignId}::uuid FOR UPDATE`;
    const owned = await tx.marketingCampaign.updateMany({
      where: {
        id: campaignId,
        status: MarketingCampaignStatus.sending,
        dispatchLeaseId: leaseId,
      },
      data: {
        dispatchLeaseExpiresAt: new Date(Date.now() + DISPATCH_LEASE_MS),
      },
    });
    if (owned.count !== 1) return 'lease_lost';
    const claimed = await tx.marketingDelivery.updateMany({
      where: { id: deliveryId, status: MarketingDeliveryStatus.pending },
      data: { status: MarketingDeliveryStatus.sending },
    });
    return claimed.count === 1 ? 'claimed' : 'not_pending';
  });
}

/**
 * Reclama y envía una entrega. La llamada a WhatsApp ocurre fuera de la
 * transacción; solo se cierra si sigue en `sending`. Un fallo del proveedor se
 * registra con el celular enmascarado y no corta el resto; un fallo al
 * persistir el resultado propaga el error.
 */
async function deliverOne(
  prisma: PrismaService,
  whatsapp: WhatsAppService,
  logger: AppLogger,
  campaign: MarketingCampaign,
  leaseId: string,
  delivery: { id: string; phone: string },
): Promise<DeliveryOutcome> {
  const claim = await claimDelivery(prisma, campaign.id, leaseId, delivery.id);
  if (claim === 'lease_lost') return 'lease_lost';
  if (claim === 'not_pending') return 'done';

  try {
    await whatsapp.sendCampaignMessage({
      to: delivery.phone,
      title: campaign.title,
      message: campaign.message,
      bannerUrl: campaign.bannerUrl,
    });
  } catch (error) {
    await prisma.marketingDelivery
      .updateMany({
        where: { id: delivery.id, status: MarketingDeliveryStatus.sending },
        data: { status: MarketingDeliveryStatus.failed },
      })
      .catch(() => undefined);
    // El celular se registra enmascarado y el mensaje nunca.
    logger.raw.warn(
      {
        event: 'marketing_delivery_failed',
        campaignId: campaign.id,
        to: maskPhoneSuffix(delivery.phone),
        err: error,
      },
      'marketing_delivery_failed',
    );
    return 'done';
  }

  // WhatsApp ya aceptó el mensaje: si falla la escritura de `sent` solo se
  // reintenta esa escritura, nunca el envío. Si el reintento falla, la entrega
  // queda en `sending` y el error se propaga para que el cierre la cuente como
  // fallida (resultado incierto).
  await markDeliverySent(prisma, logger, campaign.id, delivery);
  return 'done';
}

/**
 * Confirma la entrega como `sent`. Si la escritura condicional no modifica
 * filas porque otro despacho ya cerró la entrega (p. ej. como `failed` tras
 * recuperar la concesión vencida), registra la discrepancia y reconcilia la
 * entrega y los contadores de la campaña sin reenviar el mensaje.
 */
async function markDeliverySent(
  prisma: PrismaService,
  logger: AppLogger,
  campaignId: string,
  delivery: { id: string; phone: string },
): Promise<void> {
  const write = () =>
    prisma.marketingDelivery.updateMany({
      where: { id: delivery.id, status: MarketingDeliveryStatus.sending },
      data: { status: MarketingDeliveryStatus.sent, sentAt: new Date() },
    });
  let written: { count: number };
  try {
    written = await write();
  } catch {
    written = await write();
  }
  if (written.count === 1) return;

  logger.raw.warn(
    {
      event: 'marketing_delivery_sent_after_close',
      campaignId,
      deliveryId: delivery.id,
      to: maskPhoneSuffix(delivery.phone),
    },
    'marketing_delivery_sent_after_close',
  );
  await reconcileAcceptedDelivery(prisma, campaignId, delivery.id);
}

/**
 * Reconcilia una entrega que WhatsApp aceptó después de que otro despacho la
 * cerrara: la marca `sent` y recalcula contadores y estado de la campaña en una
 * transacción con la fila de la campaña bloqueada. Nunca reenvía el mensaje.
 */
async function reconcileAcceptedDelivery(
  prisma: PrismaService,
  campaignId: string,
  deliveryId: string,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "marketing_campaigns" WHERE "id" = ${campaignId}::uuid FOR UPDATE`;
    const updated = await tx.marketingDelivery.updateMany({
      where: { id: deliveryId, status: { not: MarketingDeliveryStatus.sent } },
      data: { status: MarketingDeliveryStatus.sent, sentAt: new Date() },
    });
    if (updated.count !== 1) return false;
    const { recipients, pending, sending, sent, failed } =
      await deliveryCounts(tx, campaignId);
    const status = campaignStatusFor({ pending, sending, sent });
    const campaign = await tx.marketingCampaign.findUnique({
      where: { id: campaignId },
      select: { sentAt: true },
    });
    await tx.marketingCampaign.update({
      where: { id: campaignId },
      data: {
        status,
        recipients,
        sentCount: sent,
        failedCount: failed,
        ...(status === MarketingCampaignStatus.sending
          ? {}
          : { sentAt: campaign?.sentAt ?? new Date() }),
      },
    });
    return true;
  });
}

/** Cuenta entregas por estado dentro de la transacción indicada. */
async function deliveryCounts(
  tx: Prisma.TransactionClient,
  campaignId: string,
): Promise<{
  recipients: number;
  pending: number;
  sending: number;
  sent: number;
  failed: number;
}> {
  const [recipients, pending, sending, sent, failed] = await Promise.all([
    tx.marketingDelivery.count({ where: { campaignId } }),
    tx.marketingDelivery.count({
      where: { campaignId, status: MarketingDeliveryStatus.pending },
    }),
    tx.marketingDelivery.count({
      where: { campaignId, status: MarketingDeliveryStatus.sending },
    }),
    tx.marketingDelivery.count({
      where: { campaignId, status: MarketingDeliveryStatus.sent },
    }),
    tx.marketingDelivery.count({
      where: { campaignId, status: MarketingDeliveryStatus.failed },
    }),
  ]);
  return { recipients, pending, sending, sent, failed };
}

/** La campaña sigue en envío mientras queden entregas pendientes o en vuelo. */
function campaignStatusFor(input: {
  pending: number;
  sending: number;
  sent: number;
}): MarketingCampaignStatus {
  if (input.pending > 0 || input.sending > 0) {
    return MarketingCampaignStatus.sending;
  }
  return input.sent > 0
    ? MarketingCampaignStatus.sent
    : MarketingCampaignStatus.failed;
}

/**
 * Clientes registrados con celular: usuarios activos con teléfono en su perfil
 * que cumplen la audiencia (ciudad y rango de edad). Los números inválidos o
 * repetidos se omiten y no consumen el tope; se pagina sobre los clientes hasta
 * reunir `limit` teléfonos válidos y únicos, y un cliente válido adicional
 * marca `truncated`.
 */
async function resolveRecipients(
  prisma: Prisma.TransactionClient,
  limit: number,
  audience: MarketingAudience,
): Promise<{
  phones: string[];
  skipped: number;
  truncated: boolean;
}> {
  const where = audienceWhere(audience, new Date());
  const pageSize = Math.max(limit + 1, 50);
  const seen = new Set<string>();
  const phones: string[] = [];
  let skipped = 0;
  let cursorId: string | null = null;

  while (phones.length <= limit) {
    const page: Array<{
      id: string;
      profile: { phone: string | null } | null;
    }> = await prisma.user.findMany({
      where,
      select: { id: true, profile: { select: { phone: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: pageSize,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
    });

    for (const user of page) {
      const phone = normalizeColombianMobile(user.profile?.phone);
      if (!phone || seen.has(phone)) {
        skipped += 1;
        continue;
      }
      if (phones.length >= limit) {
        return { phones, skipped, truncated: true };
      }
      seen.add(phone);
      phones.push(phone);
    }

    if (page.length < pageSize) break;
    cursorId = page[page.length - 1].id;
  }

  return { phones, skipped, truncated: false };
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
  const year = day.getUTCFullYear() - years;
  const month = day.getUTCMonth();
  // 29 de febrero en un año no bisiesto se ajusta al último día del mes de
  // destino (28 de febrero) en vez de desbordar a marzo.
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(year, month, Math.min(day.getUTCDate(), lastDay)),
  );
}
