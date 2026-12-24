\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL search_path = pg_catalog, public;
LOCK TABLE public.shifts, public.shift_closes, public.shift_withdrawals IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.shifts WHERE legacy_recovery AND status = 'open') THEN
    RAISE EXCEPTION 'Cerrar primero todos los turnos de recuperación';
  END IF;
END;
$$;
DROP TRIGGER reject_legacy_withdrawal ON public.shift_withdrawals;
DROP FUNCTION public.reject_legacy_withdrawal();
DROP TRIGGER finish_legacy_close ON public.shift_closes;
DROP FUNCTION public.finish_legacy_close();
DROP TRIGGER guard_legacy_close ON public.shift_closes;
DROP FUNCTION public.guard_legacy_close();
DROP TRIGGER guard_legacy_shift ON public.shifts;
DROP FUNCTION public.guard_legacy_shift();
ALTER TABLE public.shifts DROP COLUMN legacy_recovery;
COMMIT;
