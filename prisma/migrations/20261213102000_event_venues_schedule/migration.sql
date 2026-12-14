-- Multisede y calendario de partidos del bloque de eventos.
--
-- `competition_venues` declara las sedes participantes: la sede dueña
-- (`competitions.establishment_id`) siempre tiene fila `is_primary`, y el
-- índice parcial garantiza una sola primaria por competencia.
--
-- `match_schedules` es el bloque de calendario de un partido. La ocupación de
-- la cancha no se duplica aquí: la reserva real es la fila de `bookings` que
-- crea el servicio en la misma transacción, y el no-cruce lo sigue impidiendo
-- la restricción GiST `bookings_no_overlap`. La FK compuesta
-- (space_id, establishment_id) impide bloquear una cancha de otra sede.

-- CreateEnum
CREATE TYPE "CompetitionVisibility" AS ENUM ('public', 'private');

-- AlterTable
ALTER TABLE "competitions"
  ADD COLUMN "visibility" "CompetitionVisibility" NOT NULL DEFAULT 'public';

-- CreateTable
CREATE TABLE "competition_venues" (
    "id" UUID NOT NULL,
    "competition_id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "competition_venues_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "competition_venues_competition_id_establishment_id_key"
  ON "competition_venues"("competition_id", "establishment_id");

-- CreateIndex
CREATE INDEX "competition_venues_establishment_id_idx"
  ON "competition_venues"("establishment_id");

-- Una sede primaria por competencia: la dueña.
CREATE UNIQUE INDEX "competition_venues_primary_key"
  ON "competition_venues"("competition_id")
  WHERE "is_primary";

-- Backfill: toda competencia existente ya está jugando en su sede dueña.
INSERT INTO "competition_venues" ("id", "competition_id", "establishment_id", "is_primary")
SELECT gen_random_uuid(), "id", "establishment_id", true
FROM "competitions"
ON CONFLICT DO NOTHING;

-- CreateTable
CREATE TABLE "match_schedules" (
    "id" UUID NOT NULL,
    "match_id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "space_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "match_schedules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "match_schedules_range_check" CHECK ("ends_at" > "starts_at")
);

-- CreateIndex
CREATE UNIQUE INDEX "match_schedules_match_id_key" ON "match_schedules"("match_id");

-- CreateIndex
CREATE UNIQUE INDEX "match_schedules_booking_id_key" ON "match_schedules"("booking_id");

-- CreateIndex
CREATE INDEX "match_schedules_establishment_id_starts_at_idx"
  ON "match_schedules"("establishment_id", "starts_at");

-- CreateIndex
CREATE INDEX "match_schedules_space_id_starts_at_idx"
  ON "match_schedules"("space_id", "starts_at");

-- AddForeignKey
ALTER TABLE "competition_venues"
  ADD CONSTRAINT "competition_venues_competition_id_fkey"
  FOREIGN KEY ("competition_id") REFERENCES "competitions"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competition_venues"
  ADD CONSTRAINT "competition_venues_establishment_id_fkey"
  FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_schedules"
  ADD CONSTRAINT "match_schedules_match_id_fkey"
  FOREIGN KEY ("match_id") REFERENCES "matches"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_schedules"
  ADD CONSTRAINT "match_schedules_establishment_id_fkey"
  FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_schedules"
  ADD CONSTRAINT "match_schedules_booking_id_fkey"
  FOREIGN KEY ("booking_id") REFERENCES "bookings"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey (aislamiento multi-sede de la cancha, igual que en bookings)
ALTER TABLE "match_schedules"
  ADD CONSTRAINT "match_schedules_space_id_establishment_id_fkey"
  FOREIGN KEY ("space_id", "establishment_id") REFERENCES "spaces"("id", "establishment_id")
  ON DELETE CASCADE ON UPDATE CASCADE;
