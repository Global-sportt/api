-- Reserva del tenant con datos de contacto del jugador (correo y celular).
-- La API lo usa para WhatsApp y acciones de cobro sin ampliar el listado de reservas.
CREATE OR REPLACE FUNCTION get_booking_with_player_contact(
  p_establishment_id UUID,
  p_booking_id UUID
)
RETURNS TABLE (
  id UUID,
  public_code TEXT,
  establishment_id UUID,
  space_id UUID,
  player_id UUID,
  created_by_user_id UUID,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  status "BookingStatus",
  payment_method "PaymentMethod",
  total_minor BIGINT,
  currency TEXT,
  expires_at TIMESTAMPTZ,
  last_payment_reminder_at TIMESTAMPTZ,
  last_payment_link_email_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  player_email TEXT,
  player_phone TEXT
)
LANGUAGE sql
STABLE
STRICT
AS $$
  SELECT
    b.id,
    b.public_code,
    b.establishment_id,
    b.space_id,
    b.player_id,
    b.created_by_user_id,
    b.starts_at,
    b.ends_at,
    b.status,
    b.payment_method,
    b.total_minor,
    b.currency,
    b.expires_at,
    b.last_payment_reminder_at,
    b.last_payment_link_email_at,
    b.created_at,
    b.updated_at,
    u.email AS player_email,
    NULLIF(TRIM(pr.phone), '') AS player_phone
  FROM bookings b
  INNER JOIN users u ON u.id = b.player_id
  LEFT JOIN profiles pr ON pr.user_id = b.player_id
  WHERE b.id = p_booking_id
    AND b.establishment_id = p_establishment_id;
$$;