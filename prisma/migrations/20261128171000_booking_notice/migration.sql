-- Aviso interno que se crea al guardar una reserva.
--
-- Un aviso por reserva (unique booking_id) con una fila por destinatario. El
-- estado, los intentos y el motivo viven en el aviso para poder reintentar
-- cuando no hubo destinatarios (por ejemplo, una sede sin Administrador y con
-- el aviso al Dueño apagado).

-- CreateEnum
CREATE TYPE "BookingNoticeStatus" AS ENUM ('delivered', 'failed');

-- CreateEnum
CREATE TYPE "BookingNoticeDeliveryStatus" AS ENUM ('delivered', 'failed');

-- CreateEnum
CREATE TYPE "BookingNoticeRecipientRole" AS ENUM ('staff', 'owner');

-- CreateTable
CREATE TABLE "booking_notices" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "space_id" UUID NOT NULL,
    "player_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "total_minor" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "payment_method" "PaymentMethod" NOT NULL,
    "status" "BookingNoticeStatus" NOT NULL DEFAULT 'delivered',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "failure_reason" TEXT,
    "next_attempt_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "booking_notices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_notice_deliveries" (
    "id" UUID NOT NULL,
    "notice_id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "recipient_user_id" UUID NOT NULL,
    "recipient_role" "BookingNoticeRecipientRole" NOT NULL,
    "status" "BookingNoticeDeliveryStatus" NOT NULL DEFAULT 'delivered',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "failure_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "booking_notice_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "booking_notices_booking_id_key" ON "booking_notices"("booking_id");

-- CreateIndex
CREATE UNIQUE INDEX "booking_notices_id_establishment_id_key" ON "booking_notices"("id", "establishment_id");

-- CreateIndex
CREATE INDEX "booking_notices_establishment_id_created_at_idx" ON "booking_notices"("establishment_id", "created_at");

-- CreateIndex
CREATE INDEX "booking_notices_status_next_attempt_at_idx" ON "booking_notices"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "booking_notice_deliveries_notice_recipient_key" ON "booking_notice_deliveries"("notice_id", "recipient_user_id");

-- CreateIndex
CREATE INDEX "booking_notice_deliveries_recipient_scope_idx" ON "booking_notice_deliveries"("recipient_user_id", "establishment_id", "created_at");

-- AddForeignKey
ALTER TABLE "booking_notices"
  ADD CONSTRAINT "booking_notices_establishment_id_fkey"
  FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_notices"
  ADD CONSTRAINT "booking_notices_booking_id_fkey"
  FOREIGN KEY ("booking_id") REFERENCES "bookings"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
-- Aislamiento multi-sede: el par (notice_id, establishment_id) debe existir en
-- booking_notices. Un destinatario nunca puede pertenecer a otra sede.
ALTER TABLE "booking_notice_deliveries"
  ADD CONSTRAINT "booking_notice_deliveries_notice_id_establishment_id_fkey"
  FOREIGN KEY ("notice_id", "establishment_id") REFERENCES "booking_notices"("id", "establishment_id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_notice_deliveries"
  ADD CONSTRAINT "booking_notice_deliveries_recipient_user_id_fkey"
  FOREIGN KEY ("recipient_user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- CheckConstraints
ALTER TABLE "booking_notices"
  ADD CONSTRAINT "booking_notices_total_minor_check"
  CHECK ("total_minor" >= 0);

ALTER TABLE "booking_notices"
  ADD CONSTRAINT "booking_notices_time_range_check"
  CHECK ("ends_at" > "starts_at");

ALTER TABLE "booking_notices"
  ADD CONSTRAINT "booking_notices_attempts_check"
  CHECK ("attempts" >= 0);

ALTER TABLE "booking_notice_deliveries"
  ADD CONSTRAINT "booking_notice_deliveries_attempts_check"
  CHECK ("attempts" >= 0);

-- Rollback manual (Prisma no genera migraciones inversas):
-- DROP TABLE IF EXISTS "booking_notice_deliveries";
-- DROP TABLE IF EXISTS "booking_notices";
-- DROP TYPE IF EXISTS "BookingNoticeRecipientRole";
-- DROP TYPE IF EXISTS "BookingNoticeDeliveryStatus";
-- DROP TYPE IF EXISTS "BookingNoticeStatus";
