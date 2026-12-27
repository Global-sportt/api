-- La reserva y el cierre comparten la clave de lockEstablishmentDay.
-- El día del turno prevalece si la sede cambió de zona horaria.
CREATE OR REPLACE FUNCTION lock_cash_booking_day() RETURNS trigger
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
    -- La API anterior convierte las exclusiones en 409. La marca solo existe
    -- durante la recuperación y no altera el bloqueo ni permite ventas tardías.
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_attribute
               WHERE attrelid = 'shifts'::regclass AND attname = 'legacy_recovery'
                 AND NOT attisdropped) THEN
      RAISE EXCEPTION 'SHIFT_ALREADY_CLOSED' USING ERRCODE = '23P01';
    END IF;
    RAISE EXCEPTION 'SHIFT_ALREADY_CLOSED' USING ERRCODE = '23S01';
  END IF;
  RETURN NEW;
END;
$$;
