-- Drenar aperturas y reaperturas antes del despliegue. El bloqueo también
-- cubre una apertura concurrente entre la comprobación y el ALTER TABLE.
BEGIN;
LOCK TABLE "shifts" IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "shifts" WHERE status = 'open') THEN
    RAISE EXCEPTION 'Hay turnos abiertos. Conciliar y cerrar con la versión anterior antes de migrar.';
  END IF;
END $$;

-- Solo los turnos históricos cerrados reciben la base contable anterior.
-- La imagen anterior no podrá abrir turnos sin registrar la base.
ALTER TABLE "shifts"
  ADD COLUMN "opening_version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "opening_cash_minor" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "shifts" ALTER COLUMN "opening_cash_minor" DROP DEFAULT;

ALTER TABLE "shifts"
  ADD CONSTRAINT "shifts_opening_cash_minor_check"
  CHECK ("opening_cash_minor" >= 0) NOT VALID;
COMMIT;
