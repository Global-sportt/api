-- Esquema migrado sin datos reales ni claves externas, en una base exclusiva de CI.
\set ON_ERROR_STOP on
INSERT INTO shifts (id, establishment_id, date, starts_at, ends_at, responsible_user_id,
  opened_at, opened_by_user_id, updated_at, opening_cash_minor, cash_count_id, declared_cash_minor, declared_at)
VALUES ('00000000-0000-4000-8000-000000000001', gen_random_uuid(), current_date,
  now(), now()+interval '1 hour', gen_random_uuid(), now(), gen_random_uuid(), now(), 50, gen_random_uuid(), 42, now());

\ir ../ops/enable-legacy-shifts.sql
DO $$
BEGIN
  BEGIN
    UPDATE shifts SET status = 'closed' WHERE NOT legacy_recovery;
    RAISE EXCEPTION 'Se permitió modificar un turno protegido';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Turno protegido durante la recuperación' THEN RAISE; END IF;
  END;
END;
$$;

-- Misma secuencia y columnas que escribe la API anterior.
INSERT INTO shifts (id, establishment_id, date, starts_at, ends_at, responsible_user_id,
  opened_at, opened_by_user_id, updated_at)
VALUES (gen_random_uuid(), gen_random_uuid(), current_date, now(), now()+interval '1 hour',
  gen_random_uuid(), now(), gen_random_uuid(), now());

BEGIN;
UPDATE shifts SET status = 'closed', closed_at = now(), closed_by_user_id = opened_by_user_id
WHERE legacy_recovery;
INSERT INTO shift_closes (id, shift_id, establishment_id, closed_at, closed_by_user_id,
  responsible_user_id, bookings_count, no_show_count, cancelled_count, total_minor, adjustments_total_minor, currency)
SELECT gen_random_uuid(), id, establishment_id, closed_at, closed_by_user_id, responsible_user_id,
  2, 0, 0, 300, -20, 'COP' FROM shifts WHERE legacy_recovery;
INSERT INTO shift_close_payment_totals (id, shift_close_id, payment_method, bookings_count, total_minor)
SELECT gen_random_uuid(), id, 'cash', 1, 200 FROM shift_closes;
INSERT INTO shift_close_payment_totals (id, shift_close_id, payment_method, bookings_count, total_minor)
SELECT gen_random_uuid(), id, 'transfer', 1, 100 FROM shift_closes;
INSERT INTO shift_close_adjustments (id, shift_close_id, payment_method, amount_minor, reason)
SELECT gen_random_uuid(), id, 'cash', -20, 'ajuste' FROM shift_closes;
COMMIT;

\ir ../ops/disable-legacy-shifts.sql
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM shift_closes WHERE shift_total_minor = 300 AND profit_minor = 300
    AND expected_cash_minor = 180 AND cash_sales_minor = 200 AND counted_cash_minor IS NULL
    AND cash_difference_minor IS NULL) THEN RAISE EXCEPTION 'Foto histórica incorrecta'; END IF;
  IF NOT EXISTS (SELECT 1 FROM shifts WHERE declared_cash_minor = 42 AND opening_cash_minor = 50
    AND cash_count_id IS NOT NULL AND status = 'open') THEN RAISE EXCEPTION 'Se perdió la declaración'; END IF;
  BEGIN
    INSERT INTO shifts (id, establishment_id, date, starts_at, ends_at, responsible_user_id,
      opened_at, opened_by_user_id, updated_at)
    VALUES (gen_random_uuid(), gen_random_uuid(), current_date, now(), now()+interval '1 hour',
      gen_random_uuid(), now(), gen_random_uuid(), now());
    RAISE EXCEPTION 'El contrato anterior sigue habilitado';
  EXCEPTION WHEN not_null_violation THEN
    IF SQLERRM NOT LIKE '%opening_cash_minor%' THEN RAISE; END IF;
  END;
END;
$$;
