-- Un intervalo operativo no se puede cubrir dos veces en la misma sede,
-- aunque el turno anterior ya esté cerrado.
--
-- El cierre diario suma las fotos vigentes de los turnos del día. La exclusión
-- anterior solo miraba los turnos `open`, así que después de cerrar un turno se
-- podía abrir otro sobre el mismo intervalo: al cerrarse también, la foto
-- diaria sumaba dos snapshots de las mismas reservas. La exclusión pasa a
-- cubrir todos los estados.
--
-- El rango sigue siendo semiabierto `[starts_at, ends_at)`, así que los turnos
-- contiguos conviven (10:00-14:00 y 14:00-18:00), y reabrir un turno cuya
-- franja quedó libre sigue permitido: la restricción es sobre intervalos, no
-- sobre el estado.
--
-- Si la tabla ya tuviera turnos solapados (datos previos a esta regla), la
-- migración falla con un mensaje explícito en vez de un error de constraint
-- sin contexto.

DO $$
DECLARE
  overlapping_pairs integer;
BEGIN
  SELECT count(*)
    INTO overlapping_pairs
    FROM "shifts" AS a
    JOIN "shifts" AS b
      ON a."establishment_id" = b."establishment_id"
     AND a."id" < b."id"
     AND tstzrange(a."starts_at", a."ends_at", '[)')
         && tstzrange(b."starts_at", b."ends_at", '[)');

  IF overlapping_pairs > 0 THEN
    RAISE EXCEPTION
      'Hay % par(es) de turnos solapados en la misma sede; resuélvelos antes de aplicar shifts_no_establishment_overlap.',
      overlapping_pairs;
  END IF;
END
$$;

ALTER TABLE "shifts" DROP CONSTRAINT "shifts_no_establishment_overlap";

ALTER TABLE "shifts"
  ADD CONSTRAINT "shifts_no_establishment_overlap"
  EXCLUDE USING gist (
    "establishment_id" WITH =,
    tstzrange("starts_at", "ends_at", '[)') WITH &&
  );

-- Rollback manual (Prisma no genera migraciones inversas):
-- ALTER TABLE "shifts" DROP CONSTRAINT "shifts_no_establishment_overlap";
-- ALTER TABLE "shifts"
--   ADD CONSTRAINT "shifts_no_establishment_overlap"
--   EXCLUDE USING gist (
--     "establishment_id" WITH =,
--     tstzrange("starts_at", "ends_at", '[)') WITH &&
--   )
--   WHERE ("status" = 'open');
