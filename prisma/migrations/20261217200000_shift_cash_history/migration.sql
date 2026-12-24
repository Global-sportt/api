-- Validar una vez liberados los bloqueos exclusivos de las migraciones previas.
ALTER TABLE "shifts" VALIDATE CONSTRAINT "shifts_opening_cash_minor_check";
ALTER TABLE "shift_closes"
  VALIDATE CONSTRAINT "shift_closes_counted_cash_minor_check",
  VALIDATE CONSTRAINT "shift_closes_verified_opening_cash_minor_check";

-- Antes del arqueo no había base ni retiros. Usar solo la foto del cierre,
-- incluso para turnos reabiertos. Conteo y diferencia permanecen en NULL.
WITH history AS (
  SELECT c.id,
    COALESCE((SELECT SUM(p.total_minor) FROM shift_close_payment_totals p
              WHERE p.shift_close_id = c.id AND p.payment_method = 'cash'), 0) AS sales,
    COALESCE((SELECT SUM(a.amount_minor) FROM shift_close_adjustments a
              WHERE a.shift_close_id = c.id AND a.payment_method = 'cash'), 0) AS adjustments
  FROM shift_closes c
  WHERE c.counted_cash_minor IS NULL
)
UPDATE shift_closes c
SET cash_sales_minor = h.sales,
    shift_total_minor = c.opening_cash_minor + c.total_minor,
    profit_minor = c.total_minor,
    expected_cash_minor = c.opening_cash_minor + h.sales + h.adjustments - c.withdrawals_total_minor
FROM history h
WHERE c.id = h.id;
