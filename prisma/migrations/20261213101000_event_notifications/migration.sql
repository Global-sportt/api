-- Notificaciones in-app del módulo de eventos.
--
-- Alcance mínimo: aviso al líder cuando un jugador solicita ingresar a un
-- equipo privado. Sin correo ni cola externa; la consulta y el marcado de
-- leído viven en `/me/eventos/notificaciones`.
--
-- Se omite el índice parcial `security_groups_establishment_id_slug_key` que
-- el diff vuelve a emitir (deriva aceptada del ADR-016).

-- CreateEnum
CREATE TYPE "EventNotificationType" AS ENUM ('team_join_request');

-- CreateTable
CREATE TABLE "event_notifications" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "competition_id" UUID NOT NULL,
    "team_id" UUID,
    "type" "EventNotificationType" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "read_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "event_notifications_user_id_read_at_created_at_idx" ON "event_notifications"("user_id", "read_at", "created_at");

-- CreateIndex
CREATE INDEX "event_notifications_competition_id_idx" ON "event_notifications"("competition_id");

-- AddForeignKey
ALTER TABLE "event_notifications" ADD CONSTRAINT "event_notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_notifications" ADD CONSTRAINT "event_notifications_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_notifications" ADD CONSTRAINT "event_notifications_competition_id_fkey" FOREIGN KEY ("competition_id") REFERENCES "competitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_notifications" ADD CONSTRAINT "event_notifications_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE SET NULL ON UPDATE CASCADE;

