-- Cada movimiento invalida incluso conteos físicos aún no enviados.
CREATE OR REPLACE FUNCTION invalidate_booking_cash_count() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  previous_cash bigint := 0;
  current_cash bigint := 0;
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.payment_method = 'cash'
     AND OLD.status IN ('confirmed', 'checked_in', 'completed', 'no_show') THEN
    previous_cash := OLD.total_minor;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.payment_method = 'cash'
     AND NEW.status IN ('confirmed', 'checked_in', 'completed', 'no_show') THEN
    current_cash := NEW.total_minor;
  END IF;
  IF previous_cash = current_cash AND (previous_cash = 0 OR
     (OLD.establishment_id, OLD.starts_at, OLD.ends_at) =
     (NEW.establishment_id, NEW.starts_at, NEW.ends_at)) THEN
    RETURN NULL;
  END IF;

  UPDATE shifts s
  SET opening_version = s.opening_version + 1,
      cash_count_id = NULL, declared_cash_minor = NULL, declared_at = NULL
  WHERE s.status = 'open' AND (
    (previous_cash <> 0 AND s.establishment_id = OLD.establishment_id
      AND s.starts_at <= OLD.starts_at AND s.ends_at >= OLD.ends_at)
    OR (current_cash <> 0 AND s.establishment_id = NEW.establishment_id
      AND s.starts_at <= NEW.starts_at AND s.ends_at >= NEW.ends_at)
  );
  RETURN NULL;
END;
$$;
