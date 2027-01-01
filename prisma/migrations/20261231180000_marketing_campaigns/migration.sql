-- Marketing del Maestro: campañas publicitarias que se envían por WhatsApp.
--
-- `marketing_campaigns` guarda la plantilla de la vista (título, mensaje y
-- banner), su estado y el resultado del último envío. El banner es la cabecera
-- de imagen de la plantilla aprobada y el título y el mensaje son las variables
-- del cuerpo.

-- CreateEnum
CREATE TYPE "MarketingCampaignStatus" AS ENUM ('draft', 'sending', 'sent', 'failed');

-- CreateTable
CREATE TABLE "marketing_campaigns" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "banner_url" TEXT NOT NULL,
    "status" "MarketingCampaignStatus" NOT NULL DEFAULT 'draft',
    "created_by_user_id" UUID NOT NULL,
    "recipients" INTEGER NOT NULL DEFAULT 0,
    "sent_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "skipped_count" INTEGER NOT NULL DEFAULT 0,
    "sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "marketing_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "marketing_campaigns_created_at_idx" ON "marketing_campaigns"("created_at");

-- CreateIndex
CREATE INDEX "marketing_campaigns_status_idx" ON "marketing_campaigns"("status");

-- AddForeignKey
ALTER TABLE "marketing_campaigns" ADD CONSTRAINT "marketing_campaigns_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CheckConstraints
ALTER TABLE "marketing_campaigns"
  ADD CONSTRAINT "marketing_campaigns_recipients_check"
  CHECK ("recipients" >= 0);

ALTER TABLE "marketing_campaigns"
  ADD CONSTRAINT "marketing_campaigns_sent_count_check"
  CHECK ("sent_count" >= 0);

ALTER TABLE "marketing_campaigns"
  ADD CONSTRAINT "marketing_campaigns_failed_count_check"
  CHECK ("failed_count" >= 0);

ALTER TABLE "marketing_campaigns"
  ADD CONSTRAINT "marketing_campaigns_skipped_count_check"
  CHECK ("skipped_count" >= 0);

-- Rollback manual (Prisma no genera migraciones inversas):
-- DROP TABLE IF EXISTS "marketing_campaigns";
-- DROP TYPE IF EXISTS "MarketingCampaignStatus";
