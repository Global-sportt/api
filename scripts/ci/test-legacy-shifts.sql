-- Esquema migrado sin datos reales ni claves externas, en una base exclusiva de CI.
\set ON_ERROR_STOP on
INSERT INTO shifts (id, establishment_id, date, starts_at, ends_at, responsible_user_id,
  opened_at, opened_by_user_id, updated_at, opening_cash_minor, cash_count_id, declared_cash_minor, declared_at)
VALUES ('00000000-0000-4000-8000-000000000001', gen_random_uuid(), current_date,
  now(), now()+interval '1 hour', gen_random_uuid(), now(), gen_random_uuid(), now(), 50, gen_random_uuid(), 42, now());

INSERT INTO shift_withdrawals (id, shift_id, establishment_id, opening_version, amount_minor,
  recorded_by_user_id, withdrawn_by_name, idempotency_key, request_hash)
SELECT gen_random_uuid(), id, establishment_id, opening_version, 10, opened_by_user_id,
  'Caja', 'retiro-1', 'hash' FROM shifts;

INSERT INTO permissions (id, code, resource, action, allowed_scopes, updated_at)
VALUES ('00000000-0000-4000-8000-000000000002', 'plan:read', 'plan', 'read', '{platform}', now()),
       (gen_random_uuid(), 'plan:manage', 'plan', 'manage', '{platform}', now());
INSERT INTO security_groups (id, slug, name, scope, updated_at)
VALUES (gen_random_uuid(), 'custom', 'Custom', 'global', now());
INSERT INTO security_group_permissions (group_id, permission_id, scope)
SELECT id, '00000000-0000-4000-8000-000000000002', 'platform' FROM security_groups;

CREATE TEMP TABLE cash_probe (establishment_id uuid, starts_at timestamptz, ends_at timestamptz);
CREATE TRIGGER check_cash BEFORE INSERT ON cash_probe FOR EACH ROW
EXECUTE FUNCTION public.lock_cash_booking_day();

\ir ../ops/enable-legacy-shifts.sql
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM permissions WHERE code = 'plan:read')
    OR EXISTS (SELECT 1 FROM security_group_permissions)
    OR NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'plan:manage')
    THEN RAISE EXCEPTION 'Catálogo incompatible con la API anterior'; END IF;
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

DO $$
BEGIN
  BEGIN
    INSERT INTO cash_probe SELECT establishment_id, starts_at, ends_at FROM shifts WHERE status = 'closed';
    RAISE EXCEPTION 'Se permitió una venta tardía';
  EXCEPTION WHEN SQLSTATE '23P01' THEN NULL;
  END;
END;
$$;

SELECT id AS shift_id, establishment_id AS venue_id, opening_version AS version,
  opened_by_user_id AS reviewer_id FROM shifts WHERE NOT legacy_recovery
\gset
\set counted 43
\ir ../ops/approve-legacy-close.sql
DO $$
BEGIN
  BEGIN
    UPDATE shifts SET status = 'closed', closed_at = now(), closed_by_user_id = gen_random_uuid()
      WHERE NOT legacy_recovery;
    RAISE EXCEPTION 'Cierre por otro usuario';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Turno protegido durante la recuperación' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE shifts SET status = 'closed', closed_at = now(), closed_by_user_id = opened_by_user_id
      WHERE NOT legacy_recovery;
    SET CONSTRAINTS require_recovery_snapshot IMMEDIATE;
    RAISE EXCEPTION 'Se permitió cerrar sin foto';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Falta la foto del cierre de recuperación' THEN RAISE; END IF;
  END;
END;
$$;
BEGIN;
UPDATE shifts SET status = 'closed', closed_at = now(), closed_by_user_id = opened_by_user_id
WHERE NOT legacy_recovery;
INSERT INTO shift_closes (id, shift_id, establishment_id, closed_at, closed_by_user_id,
  responsible_user_id, bookings_count, no_show_count, cancelled_count, total_minor, adjustments_total_minor, currency)
SELECT gen_random_uuid(), id, establishment_id, closed_at, closed_by_user_id, responsible_user_id,
  1, 0, 0, 20, -5, 'COP' FROM shifts WHERE NOT legacy_recovery;
INSERT INTO shift_close_payment_totals (id, shift_close_id, payment_method, bookings_count, total_minor)
SELECT gen_random_uuid(), id, 'cash', 1, 20 FROM shift_closes WHERE shift_id = :'shift_id';
INSERT INTO shift_close_adjustments (id, shift_close_id, payment_method, amount_minor, reason)
SELECT gen_random_uuid(), id, 'cash', -5, 'ajuste' FROM shift_closes WHERE shift_id = :'shift_id';
COMMIT;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM shift_legacy_backup.approved_close) THEN
    RAISE EXCEPTION 'Autorización sin consumir';
  END IF;
END;
$$;

\ir ../ops/disable-legacy-shifts.sql
DO $$
BEGIN
  BEGIN
    INSERT INTO cash_probe SELECT establishment_id, starts_at, ends_at FROM shifts WHERE status = 'closed';
    RAISE EXCEPTION 'Se permitió una venta tardía';
  EXCEPTION WHEN SQLSTATE '23S01' THEN NULL;
  END;
  IF to_regnamespace('shift_legacy_backup') IS NOT NULL THEN
    RAISE EXCEPTION 'Quedaron objetos de recuperación';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM permissions p JOIN security_group_permissions g ON g.permission_id = p.id
    JOIN security_groups sg ON sg.id = g.group_id WHERE p.code = 'plan:read'
    AND p.id = '00000000-0000-4000-8000-000000000002' AND g.scope = 'platform' AND sg.slug = 'custom')
    THEN RAISE EXCEPTION 'No se recuperó el permiso personalizado'; END IF;
  IF NOT EXISTS (SELECT 1 FROM shift_closes WHERE shift_total_minor = 300 AND profit_minor = 300
    AND expected_cash_minor = 180 AND cash_sales_minor = 200 AND counted_cash_minor IS NULL
    AND cash_difference_minor IS NULL) THEN RAISE EXCEPTION 'Foto histórica incorrecta'; END IF;
  IF NOT EXISTS (SELECT 1 FROM shift_closes WHERE declared_cash_minor = 42 AND opening_cash_minor = 50
    AND cash_count_id IS NOT NULL AND declared_at IS NOT NULL AND counted_cash_minor = 43
    AND withdrawals_total_minor = 10 AND cash_sales_minor = 20 AND expected_cash_minor = 55
    AND cash_difference_minor = -12 AND shift_total_minor = 70 AND profit_minor = 20) THEN RAISE EXCEPTION 'Se perdió la declaración'; END IF;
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
