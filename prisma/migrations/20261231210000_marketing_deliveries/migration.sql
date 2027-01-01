-- Progreso por destinatario de las campañas de Marketing.
--
-- Permite reanudar un envío interrumpido (proceso caído a mitad del despacho)
-- sin repetir a los destinatarios ya entregados: `sent` no se reenvía, y las
-- filas `sending` que quedaron en vuelo se cierran como `failed`.

-- CreateEnum
CREATE TYPE "MarketingDeliveryStatus" AS ENUM ('pending', 'sending', 'sent', 'failed');

-- CreateTable
CREATE TABLE "marketing_campaign_deliveries" (
    "id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "phone" TEXT NOT NULL,
    "status" "MarketingDeliveryStatus" NOT NULL DEFAULT 'pending',
    "sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "marketing_campaign_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "marketing_campaign_deliveries_campaign_id_phone_key" ON "marketing_campaign_deliveries"("campaign_id", "phone");

-- CreateIndex
CREATE INDEX "marketing_campaign_deliveries_campaign_id_status_idx" ON "marketing_campaign_deliveries"("campaign_id", "status");

-- AddForeignKey
ALTER TABLE "marketing_campaign_deliveries" ADD CONSTRAINT "marketing_campaign_deliveries_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "marketing_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Rollback manual (Prisma no genera migraciones inversas):
-- DROP TABLE IF EXISTS "marketing_campaign_deliveries";
-- DROP TYPE IF EXISTS "MarketingDeliveryStatus";
