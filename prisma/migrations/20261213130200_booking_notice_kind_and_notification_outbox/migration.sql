-- Avisos por motivo y outbox de push, recordatorios y aviso de cierre.
--
-- 1. `booking_notices` gana `kind` (created | cancelled): crear y cancelar son
--    hechos distintos y la unicidad pasa de `booking_id` a `(booking_id, kind)`.
-- 2. `booking_notice_deliveries.read_at` registra el marcado leído.
-- 3. `notification_pushes` es el outbox persistente (se escribe antes de
--    intentar la entrega) con `dedupe_key` único.
-- 4. `booking_reminders` programa los tres recordatorios del cliente.
-- 5. `establishment_notices` guarda avisos de sede sin reserva (cierre diario).

-- CreateEnum
CREATE TYPE "BookingNoticeKind" AS ENUM ('created', 'cancelled');

-- CreateEnum
CREATE TYPE "NotificationPushKind" AS ENUM ('booking_notice', 'booking_reminder', 'day_closed');

-- CreateEnum
CREATE TYPE "NotificationPushStatus" AS ENUM ('pending', 'sent', 'skipped_no_device', 'failed');

-- CreateEnum
CREATE TYPE "BookingReminderKind" AS ENUM ('h3', 'h1', 'start');

-- CreateEnum
CREATE TYPE "BookingReminderStatus" AS ENUM ('pending', 'sent', 'skipped', 'failed');

-- CreateEnum
CREATE TYPE "EstablishmentNoticeKind" AS ENUM ('day_closed');

-- DropIndex
DROP INDEX "booking_notices_booking_id_key";

-- DropIndex
DROP INDEX "booking_notices_establishment_id_created_at_idx";

-- AlterTable
ALTER TABLE "booking_notice_deliveries" ADD COLUMN     "read_at" TIMESTAMPTZ(6);

-- AlterTable
ALTER TABLE "booking_notices" ADD COLUMN     "kind" "BookingNoticeKind" NOT NULL DEFAULT 'created';

-- CreateTable
CREATE TABLE "notification_pushes" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "kind" "NotificationPushKind" NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "recipient_user_id" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "NotificationPushStatus" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "failure_reason" TEXT,
    "next_attempt_at" TIMESTAMPTZ(6),
    "sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "notification_pushes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_devices" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_reminders" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "player_id" UUID NOT NULL,
    "kind" "BookingReminderKind" NOT NULL,
    "scheduled_at" TIMESTAMPTZ(6) NOT NULL,
    "status" "BookingReminderStatus" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "failure_reason" TEXT,
    "next_attempt_at" TIMESTAMPTZ(6),
    "sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "booking_reminders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "establishment_notices" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "kind" "EstablishmentNoticeKind" NOT NULL DEFAULT 'day_closed',
    "dedupe_key" TEXT NOT NULL,
    "recipient_user_id" UUID NOT NULL,
    "recipient_role" "BookingNoticeRecipientRole" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "read_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "establishment_notices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "notification_pushes_dedupe_key_key" ON "notification_pushes"("dedupe_key");

-- CreateIndex
CREATE INDEX "notification_pushes_dispatch_idx" ON "notification_pushes"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "notification_pushes_recipient_idx" ON "notification_pushes"("recipient_user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "notification_devices_token_key" ON "notification_devices"("token");

-- CreateIndex
CREATE INDEX "notification_devices_user_idx" ON "notification_devices"("user_id", "revoked_at");

-- CreateIndex
CREATE INDEX "booking_reminders_due_idx" ON "booking_reminders"("status", "scheduled_at");

-- CreateIndex
CREATE UNIQUE INDEX "booking_reminders_booking_id_kind_key" ON "booking_reminders"("booking_id", "kind");

-- CreateIndex
CREATE INDEX "establishment_notices_recipient_idx" ON "establishment_notices"("recipient_user_id", "establishment_id", "created_at");

-- CreateIndex
CREATE INDEX "establishment_notices_unread_idx" ON "establishment_notices"("recipient_user_id", "read_at");

-- CreateIndex
CREATE UNIQUE INDEX "establishment_notices_dedupe_recipient_key" ON "establishment_notices"("dedupe_key", "recipient_user_id");

-- CreateIndex
CREATE INDEX "booking_notice_deliveries_unread_idx" ON "booking_notice_deliveries"("recipient_user_id", "read_at");

-- CreateIndex
CREATE INDEX "booking_notices_establishment_id_kind_created_at_idx" ON "booking_notices"("establishment_id", "kind", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "booking_notices_booking_id_kind_key" ON "booking_notices"("booking_id", "kind");

-- AddForeignKey
ALTER TABLE "notification_pushes" ADD CONSTRAINT "notification_pushes_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_pushes" ADD CONSTRAINT "notification_pushes_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_devices" ADD CONSTRAINT "notification_devices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_reminders" ADD CONSTRAINT "booking_reminders_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_reminders" ADD CONSTRAINT "booking_reminders_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_reminders" ADD CONSTRAINT "booking_reminders_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "establishment_notices" ADD CONSTRAINT "establishment_notices_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "establishment_notices" ADD CONSTRAINT "establishment_notices_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CheckConstraints
ALTER TABLE "notification_pushes"
  ADD CONSTRAINT "notification_pushes_attempts_check"
  CHECK ("attempts" >= 0);

ALTER TABLE "booking_reminders"
  ADD CONSTRAINT "booking_reminders_attempts_check"
  CHECK ("attempts" >= 0);

-- Rollback manual (Prisma no genera migraciones inversas):
-- DELETE FROM "booking_notices" WHERE "kind" = 'cancelled';
-- DROP INDEX IF EXISTS "booking_notices_booking_id_kind_key";
-- DROP INDEX IF EXISTS "booking_notices_establishment_id_kind_created_at_idx";
-- CREATE UNIQUE INDEX "booking_notices_booking_id_key" ON "booking_notices"("booking_id");
-- CREATE INDEX "booking_notices_establishment_id_created_at_idx" ON "booking_notices"("establishment_id", "created_at");
-- ALTER TABLE "booking_notices" DROP COLUMN IF EXISTS "kind";
-- ALTER TABLE "booking_notice_deliveries" DROP COLUMN IF EXISTS "read_at";
-- DROP TABLE IF EXISTS "establishment_notices";
-- DROP TABLE IF EXISTS "booking_reminders";
-- DROP TABLE IF EXISTS "notification_devices";
-- DROP TABLE IF EXISTS "notification_pushes";
-- DROP TYPE IF EXISTS "EstablishmentNoticeKind";
-- DROP TYPE IF EXISTS "BookingReminderStatus";
-- DROP TYPE IF EXISTS "BookingReminderKind";
-- DROP TYPE IF EXISTS "NotificationPushStatus";
-- DROP TYPE IF EXISTS "NotificationPushKind";
-- DROP TYPE IF EXISTS "BookingNoticeKind";

