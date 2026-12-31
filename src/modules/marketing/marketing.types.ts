import type { MarketingCampaignStatus } from '@prisma/client';

/**
 * Audiencia de una campaña de Marketing.
 *
 * `cityCode`/`cityName` acotan a una ciudad (DIVIPOLA) y `minAge`/`maxAge` a un
 * rango de edad. Todo nulo significa todos los clientes registrados.
 */
export interface MarketingAudience {
  cityCode: string | null;
  cityName: string | null;
  minAge: number | null;
  maxAge: number | null;
}

/** Campaña de Marketing tal como la ve el Maestro. */
export interface MarketingCampaignResponse {
  id: string;
  title: string;
  message: string;
  bannerUrl: string;
  status: MarketingCampaignStatus;
  audience: MarketingAudience;
  recipients: number;
  sent: number;
  failed: number;
  skipped: number;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
}

/** Resultado del envío de una campaña a los clientes registrados. */
export interface MarketingSendResult {
  campaign: MarketingCampaignResponse;
  recipients: number;
  sent: number;
  failed: number;
  skipped: number;
  /** `true` si había más clientes con celular que el tope por envío. */
  truncated: boolean;
}

/** Cuántos clientes recibirían una campaña con la audiencia indicada. */
export interface MarketingAudiencePreview {
  audience: MarketingAudience;
  /** Clientes con celular válido y único que recibirían el mensaje. */
  recipients: number;
  /** Clientes descartados por celular inválido o repetido. */
  skipped: number;
  /** `true` si hay más clientes que el tope por envío. */
  truncated: boolean;
  maxRecipients: number;
}

