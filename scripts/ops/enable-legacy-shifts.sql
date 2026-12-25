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

CREATE FUNCTION public.guard_legacy_shift() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.opening_cash_minor IS NOT NULL THEN
      RAISE EXCEPTION 'Desactivar la recuperación antes de iniciar la API nueva';
    END IF;
    -- El contrato previo no gestiona fondo. Nunca simular un conteo.
    NEW.opening_cash_minor := 0;
    NEW.legacy_recovery := true;
  ELSE
    IF NOT OLD.legacy_recovery OR NEW.cash_count_id IS NOT NULL THEN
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

CREATE FUNCTION public.guard_legacy_close() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.shift_total_minor IS NOT NULL OR NEW.counted_cash_minor IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM public.shifts WHERE id = NEW.shift_id
         AND establishment_id = NEW.establishment_id AND legacy_recovery AND status = 'closed'
     ) THEN
    RAISE EXCEPTION 'Cierre incompatible con la recuperación';
  END IF;
  NEW.shift_total_minor := NEW.total_minor;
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
BEGIN
  SELECT COALESCE(sum(total_minor), 0) INTO sales
    FROM public.shift_close_payment_totals WHERE shift_close_id = NEW.id AND payment_method = 'cash';
  SELECT COALESCE(sum(amount_minor), 0) INTO adjustments
    FROM public.shift_close_adjustments WHERE shift_close_id = NEW.id AND payment_method = 'cash';
  UPDATE public.shift_closes SET cash_sales_minor = sales,
    expected_cash_minor = sales + adjustments WHERE id = NEW.id;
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
