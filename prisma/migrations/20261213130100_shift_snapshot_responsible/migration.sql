-- Foto de turno: el responsable también queda congelado al cerrar, y cada
-- reasignación deja un rastro persistente (no solo el log de la API).
ALTER TABLE "shift_closes"
  ADD COLUMN "responsible_user_id" UUID;

UPDATE "shift_closes" AS c
SET "responsible_user_id" = s."responsible_user_id"
FROM "shifts" AS s
WHERE s."id" = c."shift_id";

ALTER TABLE "shift_closes"
  ALTER COLUMN "responsible_user_id" SET NOT NULL;

ALTER TABLE "shift_closes"
  ADD CONSTRAINT "shift_closes_responsible_user_id_fkey"
  FOREIGN KEY ("responsible_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "shift_responsible_changes" (
    "id" UUID NOT NULL,
    "shift_id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "previous_user_id" UUID NOT NULL,
    "new_user_id" UUID NOT NULL,
    "changed_by_user_id" UUID NOT NULL,
    "changed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shift_responsible_changes_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "shift_responsible_changes_shift_id_changed_at_idx"
  ON "shift_responsible_changes"("shift_id", "changed_at");

CREATE INDEX "shift_responsible_changes_establishment_id_changed_at_idx"
  ON "shift_responsible_changes"("establishment_id", "changed_at");

-- La clave compuesta mantiene el aislamiento por sede también en la auditoría.
ALTER TABLE "shift_responsible_changes"
  ADD CONSTRAINT "shift_responsible_changes_shift_id_establishment_id_fkey"
  FOREIGN KEY ("shift_id", "establishment_id")
  REFERENCES "shifts"("id", "establishment_id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "shift_responsible_changes"
  ADD CONSTRAINT "shift_responsible_changes_changed_by_user_id_fkey"
  FOREIGN KEY ("changed_by_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "shift_responsible_changes"
  ADD CONSTRAINT "shift_responsible_changes_previous_user_id_fkey"
  FOREIGN KEY ("previous_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "shift_responsible_changes"
  ADD CONSTRAINT "shift_responsible_changes_new_user_id_fkey"
  FOREIGN KEY ("new_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Asociación reserva → responsable del turno que cubre su franja. El alta de
-- reservas inserta con SQL crudo; un trigger BEFORE INSERT garantiza la foto
-- incluso si el código de la API cambia o se inserta por otra vía. La consulta
-- solo considera turnos abiertos que contienen por completo la reserva.
CREATE OR REPLACE FUNCTION "set_booking_responsible_admin"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  SELECT s."responsible_user_id"
    INTO NEW."responsible_admin_id"
    FROM "shifts" AS s
   WHERE s."establishment_id" = NEW."establishment_id"
     AND s."status" = 'open'
     AND s."starts_at" <= NEW."starts_at"
     AND s."ends_at" >= NEW."ends_at"
   ORDER BY s."starts_at" DESC
   LIMIT 1;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "bookings_set_responsible_admin"
  BEFORE INSERT ON "bookings"
  FOR EACH ROW
  EXECUTE FUNCTION "set_booking_responsible_admin"();
