-- La reserva y el cierre comparten la clave de lockEstablishmentDay.
-- El día del turno prevalece si la sede cambió de zona horaria.
CREATE FUNCTION lock_cash_booking_day() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  local_day date;
BEGIN
  SELECT COALESCE((
    SELECT s.date FROM shifts s
    WHERE s.establishment_id = NEW.establishment_id
      AND s.starts_at <= NEW.starts_at AND s.ends_at >= NEW.ends_at
    LIMIT 1
  ), (NEW.starts_at AT TIME ZONE e.timezone)::date)
  INTO local_day FROM establishments e WHERE e.id = NEW.establishment_id;

  PERFORM pg_advisory_xact_lock(hashtext(NEW.establishment_id::text),
                                hashtext(to_char(local_day, 'YYYY-MM-DD')));

  -- Volver a consultar tras la espera. Nunca añadir una venta a una foto congelada.
  IF EXISTS (
    SELECT 1 FROM shifts s
    WHERE s.establishment_id = NEW.establishment_id AND s.status = 'closed'
      AND s.starts_at <= NEW.starts_at AND s.ends_at >= NEW.ends_at
  ) THEN
    RAISE EXCEPTION 'SHIFT_ALREADY_CLOSED' USING ERRCODE = '23S01';
  END IF;
  RETURN NEW;
END;
$$;

-- Antes de bookings_set_responsible_admin, también para altas por SQL directo.
CREATE TRIGGER bookings_lock_cash_day
  BEFORE INSERT ON bookings FOR EACH ROW
  WHEN (NEW.payment_method = 'cash' AND NEW.total_minor <> 0
        AND NEW.status IN ('confirmed', 'checked_in', 'completed', 'no_show'))
  EXECUTE FUNCTION lock_cash_booking_day();

-- Misma contribución al efectivo que summarizeShiftBookings. El trigger AFTER
-- solo invalida si se escribió la reserva, nunca en ON CONFLICT DO NOTHING.
CREATE FUNCTION invalidate_booking_cash_count() RETURNS trigger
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
  SET cash_count_id = NULL, declared_cash_minor = NULL, declared_at = NULL
  WHERE s.status = 'open' AND s.cash_count_id IS NOT NULL AND (
    (previous_cash <> 0 AND s.establishment_id = OLD.establishment_id
      AND s.starts_at <= OLD.starts_at AND s.ends_at >= OLD.ends_at)
    OR (current_cash <> 0 AND s.establishment_id = NEW.establishment_id
      AND s.starts_at <= NEW.starts_at AND s.ends_at >= NEW.ends_at)
  );
  RETURN NULL;
END;
$$;

CREATE TRIGGER bookings_invalidate_cash_count
  AFTER INSERT OR DELETE OR UPDATE OF status, total_minor, payment_method, establishment_id, starts_at, ends_at
  ON bookings FOR EACH ROW EXECUTE FUNCTION invalidate_booking_cash_count();
