-- Solo para una reversión explícita al contrato anterior, con escritores parados.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL search_path = pg_catalog, public;
LOCK TABLE public.shifts, public.shift_closes, public.shift_withdrawals IN ACCESS EXCLUSIVE MODE;

LOCK TABLE public.permissions, public.security_group_permissions IN SHARE ROW EXCLUSIVE MODE;

-- El catálogo anterior rechaza plan:read. Conservar también las asignaciones personalizadas.
CREATE SCHEMA shift_legacy_backup;
REVOKE ALL ON SCHEMA shift_legacy_backup FROM PUBLIC;
CREATE TABLE shift_legacy_backup.saved_permission AS
  SELECT * FROM public.permissions WHERE code = 'plan:read';
CREATE TABLE shift_legacy_backup.saved_grants AS
  SELECT g.* FROM public.security_group_permissions g
  JOIN shift_legacy_backup.saved_permission p ON p.id = g.permission_id;
DELETE FROM public.security_group_permissions
WHERE permission_id IN (SELECT id FROM shift_legacy_backup.saved_permission);
DELETE FROM public.permissions WHERE code = 'plan:read';

-- Una columna transitoria separa estas aperturas de todas las preexistentes.
ALTER TABLE public.shifts ADD COLUMN legacy_recovery boolean NOT NULL DEFAULT false;

-- La autorización se prepara fuera del binario anterior. El cierre sigue
-- pasando por sus controles de identidad y permisos.
CREATE TABLE shift_legacy_backup.approved_close (
  shift_id uuid PRIMARY KEY,
  establishment_id uuid NOT NULL,
  opening_version integer NOT NULL,
  reviewer_id uuid NOT NULL,
  counted bigint NOT NULL CHECK (counted >= 0),
  expires_at timestamptz NOT NULL,
  cash_count_id uuid,
  declared_cash_minor bigint,
  declared_at timestamptz
);
REVOKE ALL ON shift_legacy_backup.approved_close FROM PUBLIC;

CREATE FUNCTION public.guard_legacy_shift() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_RELID <> 'public.shifts'::regclass THEN RAISE EXCEPTION 'Tabla incompatible'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.opening_cash_minor IS NOT NULL THEN
      RAISE EXCEPTION 'Desactivar la recuperación antes de iniciar la API nueva';
    END IF;
    NEW.opening_cash_minor := 0;
    NEW.legacy_recovery := true;
  ELSIF NOT OLD.legacy_recovery THEN
    IF OLD.status <> 'open' OR NEW.status <> 'closed'
       OR NEW.responsible_user_id IS DISTINCT FROM OLD.responsible_user_id
       OR NEW.opening_version <> OLD.opening_version
       OR NOT EXISTS (
         SELECT 1 FROM shift_legacy_backup.approved_close a
         WHERE a.shift_id = OLD.id AND a.establishment_id = OLD.establishment_id
           AND a.opening_version = OLD.opening_version AND a.reviewer_id = NEW.closed_by_user_id
           AND a.cash_count_id IS NOT DISTINCT FROM OLD.cash_count_id
           AND (OLD.cash_count_id IS NULL OR a.reviewer_id <> OLD.responsible_user_id)
           AND a.expires_at > clock_timestamp() FOR UPDATE
       ) THEN
      RAISE EXCEPTION 'Turno protegido durante la recuperación';
    END IF;
    NEW.cash_count_id := NULL;
    NEW.declared_cash_minor := NULL;
    NEW.declared_at := NULL;
  ELSE
    IF NEW.cash_count_id IS NOT NULL THEN
      RAISE EXCEPTION 'Turno protegido durante la recuperación';
    END IF;
    IF OLD.status = 'closed' AND NEW.status = 'open' THEN
      NEW.opening_version := OLD.opening_version + 1;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_legacy_shift BEFORE INSERT OR UPDATE ON public.shifts
  FOR EACH ROW EXECUTE FUNCTION public.guard_legacy_shift();

-- Nunca confirmar la transición sin su foto, incluso ante una escritura parcial.
CREATE FUNCTION public.require_recovery_snapshot() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.shift_closes c
    WHERE c.shift_id = NEW.id AND c.establishment_id = NEW.establishment_id
      AND c.closed_by_user_id = NEW.closed_by_user_id AND c.closed_at = NEW.closed_at
      AND c.reopened_at IS NULL AND c.counted_cash_minor IS NOT NULL
  ) THEN RAISE EXCEPTION 'Falta la foto del cierre de recuperación'; END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER require_recovery_snapshot AFTER UPDATE ON public.shifts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NOT OLD.legacy_recovery AND OLD.status = 'open' AND NEW.status = 'closed')
  EXECUTE FUNCTION public.require_recovery_snapshot();

CREATE FUNCTION public.guard_legacy_close() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  s public.shifts%ROWTYPE;
  approval shift_legacy_backup.approved_close%ROWTYPE;
BEGIN
  IF TG_RELID <> 'public.shift_closes'::regclass THEN RAISE EXCEPTION 'Tabla incompatible'; END IF;
  SELECT * INTO STRICT s FROM public.shifts WHERE id = NEW.shift_id
    AND establishment_id = NEW.establishment_id AND status = 'closed'
    AND closed_by_user_id = NEW.closed_by_user_id AND responsible_user_id = NEW.responsible_user_id;
  IF NEW.shift_total_minor IS NOT NULL OR NEW.counted_cash_minor IS NOT NULL THEN
    RAISE EXCEPTION 'Cierre incompatible con la recuperación';
  END IF;
  IF NOT s.legacy_recovery THEN
    DELETE FROM shift_legacy_backup.approved_close
      WHERE shift_id = s.id AND establishment_id = s.establishment_id
        AND opening_version = s.opening_version AND reviewer_id = NEW.closed_by_user_id
        AND expires_at > clock_timestamp()
      RETURNING * INTO STRICT approval;
    NEW.counted_cash_minor := approval.counted;
    NEW.cash_count_id := approval.cash_count_id;
    NEW.declared_cash_minor := approval.declared_cash_minor;
    NEW.declared_at := approval.declared_at;
    SELECT COALESCE(sum(amount_minor), 0) INTO NEW.withdrawals_total_minor
      FROM public.shift_withdrawals WHERE shift_id = s.id AND establishment_id = s.establishment_id;
  END IF;
  NEW.opening_cash_minor := s.opening_cash_minor;
  NEW.shift_total_minor := s.opening_cash_minor + NEW.total_minor;
  NEW.profit_minor := NEW.total_minor;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_legacy_close BEFORE INSERT ON public.shift_closes
  FOR EACH ROW EXECUTE FUNCTION public.guard_legacy_close();

-- Prisma inserta los desgloses después de la cabecera, en la misma transacción.
CREATE FUNCTION public.finish_legacy_close() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  sales numeric;
  adjustments numeric;
  expected numeric;
  difference numeric;
  lo constant numeric := -9223372036854775808;
  hi constant numeric := 9223372036854775807;
BEGIN
  SELECT COALESCE(sum(total_minor), 0) INTO sales
    FROM public.shift_close_payment_totals WHERE shift_close_id = NEW.id AND payment_method = 'cash';
  SELECT COALESCE(sum(amount_minor), 0) INTO adjustments
    FROM public.shift_close_adjustments WHERE shift_close_id = NEW.id AND payment_method = 'cash';
  expected := NEW.opening_cash_minor + sales + adjustments - NEW.withdrawals_total_minor;
  difference := NEW.counted_cash_minor - expected;
  UPDATE public.shift_closes SET cash_sales_minor = sales,
    expected_cash_minor = CASE WHEN expected BETWEEN lo AND hi THEN expected END,
    expected_cash_wide = CASE WHEN expected NOT BETWEEN lo AND hi THEN expected END,
    cash_difference_minor = CASE WHEN difference BETWEEN lo AND hi THEN difference END,
    cash_difference_wide = CASE WHEN difference NOT BETWEEN lo AND hi THEN difference END
    WHERE id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER finish_legacy_close AFTER INSERT ON public.shift_closes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.finish_legacy_close();

CREATE FUNCTION public.reject_legacy_withdrawal() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Los retiros requieren la versión de caja';
END;
$$;
CREATE TRIGGER reject_legacy_withdrawal BEFORE INSERT ON public.shift_withdrawals
  FOR EACH ROW EXECUTE FUNCTION public.reject_legacy_withdrawal();
COMMIT;
