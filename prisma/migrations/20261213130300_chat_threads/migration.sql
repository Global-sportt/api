-- Chat cliente ↔ sede (cu-chat).
--
-- Dos tipos de hilo comparten tabla porque comparten reglas de lectura/escritura:
--   * `general`: conversación permanente de la sede con un cliente, única por
--     (establishment_id, player_id). Se garantiza con el índice parcial
--     `chat_threads_general_key` porque Prisma no puede expresarlo.
--   * `booking`: un hilo por reserva; `booking_id` es UNIQUE.
--
-- `establishment_id` se duplica en hijos para que toda consulta filtre por sede
-- sin join y para que la FK compuesta impida cruzar hilos entre sedes.

-- CreateEnum
CREATE TYPE "ChatThreadKind" AS ENUM ('general', 'booking');

-- CreateEnum
CREATE TYPE "ChatNoticeChannel" AS ENUM ('in_app', 'push');

-- CreateEnum
CREATE TYPE "ChatNoticeStatus" AS ENUM ('delivered', 'failed');

-- CreateTable
CREATE TABLE "chat_threads" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "player_id" UUID NOT NULL,
    "kind" "ChatThreadKind" NOT NULL,
    "booking_id" UUID,
    "last_message_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "chat_threads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_messages" (
    "id" UUID NOT NULL,
    "thread_id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "author_user_id" UUID NOT NULL,
    "body" VARCHAR(1000) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_message_reads" (
    "message_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "read_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_message_reads_pkey" PRIMARY KEY ("message_id","user_id")
);

-- CreateTable
CREATE TABLE "chat_message_notices" (
    "id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "recipient_user_id" UUID NOT NULL,
    "link" VARCHAR(200) NOT NULL,
    "channel" "ChatNoticeChannel" NOT NULL DEFAULT 'in_app',
    "status" "ChatNoticeStatus" NOT NULL DEFAULT 'delivered',
    "failure_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_message_notices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "chat_threads_booking_id_key" ON "chat_threads"("booking_id");

-- CreateIndex
CREATE INDEX "chat_threads_establishment_id_last_message_at_idx" ON "chat_threads"("establishment_id", "last_message_at");

-- CreateIndex
CREATE INDEX "chat_threads_player_id_last_message_at_idx" ON "chat_threads"("player_id", "last_message_at");

-- CreateIndex
CREATE UNIQUE INDEX "chat_threads_id_establishment_id_key" ON "chat_threads"("id", "establishment_id");

-- CreateIndex
CREATE INDEX "chat_messages_thread_id_created_at_idx" ON "chat_messages"("thread_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "chat_messages_id_establishment_id_key" ON "chat_messages"("id", "establishment_id");

-- CreateIndex
CREATE INDEX "chat_message_reads_user_id_read_at_idx" ON "chat_message_reads"("user_id", "read_at");

-- CreateIndex
CREATE INDEX "chat_message_notices_recipient_scope_idx" ON "chat_message_notices"("recipient_user_id", "establishment_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "chat_message_notices_message_recipient_channel_key" ON "chat_message_notices"("message_id", "recipient_user_id", "channel");

-- AddForeignKey
ALTER TABLE "chat_threads" ADD CONSTRAINT "chat_threads_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_threads" ADD CONSTRAINT "chat_threads_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_threads" ADD CONSTRAINT "chat_threads_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_thread_id_establishment_id_fkey" FOREIGN KEY ("thread_id", "establishment_id") REFERENCES "chat_threads"("id", "establishment_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_author_user_id_fkey" FOREIGN KEY ("author_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_message_reads" ADD CONSTRAINT "chat_message_reads_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "chat_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_message_reads" ADD CONSTRAINT "chat_message_reads_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_message_notices" ADD CONSTRAINT "chat_message_notices_message_id_establishment_id_fkey" FOREIGN KEY ("message_id", "establishment_id") REFERENCES "chat_messages"("id", "establishment_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_message_notices" ADD CONSTRAINT "chat_message_notices_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_message_notices" ADD CONSTRAINT "chat_message_notices_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Índices y checks que Prisma no puede representar (misma convención que
-- 20261127030000_authz_system_key_guards).
--
-- Un solo hilo general por (sede, cliente). Los hilos de reserva quedan fuera
-- del índice parcial; su unicidad es `chat_threads_booking_id_key`.
CREATE UNIQUE INDEX "chat_threads_general_key"
    ON "chat_threads" ("establishment_id", "player_id")
 WHERE "kind" = 'general';

-- El tipo y la reserva no pueden contradecirse: un hilo general nunca apunta a
-- una reserva y uno de reserva siempre la tiene.
ALTER TABLE "chat_threads" ADD CONSTRAINT "chat_threads_kind_check" CHECK (
    ("kind" = 'general' AND "booking_id" IS NULL)
    OR ("kind" = 'booking' AND "booking_id" IS NOT NULL)
);
