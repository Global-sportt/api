import type { MarketingCampaignStatus } from '@prisma/client';

/** Campaña de Marketing tal como la ve el Maestro. */
export interface MarketingCampaignResponse {
  id: string;
  title: string;
  message: string;
  bannerUrl: string;
  status: MarketingCampaignStatus;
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
