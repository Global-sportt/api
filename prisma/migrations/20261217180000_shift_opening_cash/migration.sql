-- Drenar aperturas y reaperturas antes del despliegue. El bloqueo también
-- cubre una apertura concurrente entre la comprobación y el ALTER TABLE.
BEGIN;
LOCK TABLE "shifts" IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE shift_closes, shift_close_payment_totals, shift_close_adjustments IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "shifts" WHERE status = 'open') THEN
    RAISE EXCEPTION 'Hay turnos abiertos. Conciliar y cerrar con la versión anterior antes de migrar.';
  END IF;
  -- SUM(bigint) produce numeric. Comprobar sin convertir a bigint antes del límite.
  IF EXISTS (
    SELECT 1 FROM public.shift_closes c
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(p.total_minor), 0) AS sales
      FROM public.shift_close_payment_totals p
      WHERE p.shift_close_id = c.id AND p.payment_method = 'cash'
    ) p
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(a.amount_minor), 0) AS adjustments
      FROM public.shift_close_adjustments a
      WHERE a.shift_close_id = c.id AND a.payment_method = 'cash'
    ) a
    WHERE p.sales NOT BETWEEN -9223372036854775808 AND 9223372036854775807
       OR p.sales + a.adjustments NOT BETWEEN -9223372036854775808 AND 9223372036854775807
  ) THEN
    RAISE EXCEPTION 'Hay cierres históricos de efectivo fuera del rango BIGINT. Revisar antes de migrar.';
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
