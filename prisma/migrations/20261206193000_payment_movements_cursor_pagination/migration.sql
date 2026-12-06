-- Paginación por cursor en movimientos (orden starts_at DESC, booking_id DESC).
DROP FUNCTION IF EXISTS get_establishment_payment_movements(
  UUID, "PaymentMethod", TIMESTAMPTZ, TIMESTAMPTZ, "BookingStatus", UUID, BOOLEAN, BOOLEAN, BOOLEAN
);

CREATE OR REPLACE FUNCTION get_establishment_payment_movements(
  p_establishment_id UUID,
  p_payment_method "PaymentMethod" DEFAULT NULL,
  p_from_instant TIMESTAMPTZ DEFAULT NULL,
  p_to_instant TIMESTAMPTZ DEFAULT NULL,
  p_status "BookingStatus" DEFAULT NULL,
  p_space_id UUID DEFAULT NULL,
  p_include_movements BOOLEAN DEFAULT TRUE,
  p_include_groups BOOLEAN DEFAULT TRUE,
  p_include_collected_totals BOOLEAN DEFAULT TRUE,
  p_movements_limit INT DEFAULT NULL,
  p_cursor_starts_at TIMESTAMPTZ DEFAULT NULL,
  p_cursor_booking_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
STABLE
AS $$
  WITH scoped AS (
    SELECT b.*
    FROM bookings b
    WHERE b.establishment_id = p_establishment_id
      AND (p_from_instant IS NULL OR b.starts_at >= p_from_instant)
      AND (p_to_instant IS NULL OR b.starts_at < p_to_instant)
      AND (p_status IS NULL OR b.status = p_status)
      AND (p_space_id IS NULL OR b.space_id = p_space_id)
  ),
  groups AS (
    SELECT
      s.status,
      s.payment_method,
      COUNT(*)::int AS count,
      COALESCE(SUM(s.total_minor), 0::bigint) AS total_minor
    FROM scoped s
    WHERE p_include_groups
    GROUP BY s.status, s.payment_method
  ),
  movement_rows AS (
    SELECT
      s.id AS booking_id,
      s.public_code,
      s.space_id,
      sp.name AS space_name,
      s.player_id,
      pr.display_name AS player_display_name,
      s.starts_at,
      s.ends_at,
      s.status,
      s.payment_method,
      s.total_minor,
      s.currency,
      s.updated_at
    FROM scoped s
    INNER JOIN spaces sp ON sp.id = s.space_id
    INNER JOIN users u ON u.id = s.player_id
    LEFT JOIN profiles pr ON pr.user_id = s.player_id
    WHERE p_include_movements
      AND (p_payment_method IS NULL OR s.payment_method = p_payment_method)
      AND (
        p_cursor_starts_at IS NULL
        OR p_cursor_booking_id IS NULL
        OR (s.starts_at, s.id) < (p_cursor_starts_at, p_cursor_booking_id)
      )
    ORDER BY s.starts_at DESC, s.id DESC
    LIMIT CASE
      WHEN p_include_movements AND p_movements_limit IS NOT NULL
        THEN p_movements_limit
      ELSE NULL
    END
  ),
  collected_totals AS (
    SELECT
      s.payment_method,
      COUNT(*)::int AS count,
      COALESCE(SUM(s.total_minor), 0::bigint) AS total_minor
    FROM scoped s
    WHERE p_include_collected_totals
      AND s.status IN ('confirmed', 'checked_in', 'completed', 'no_show')
    GROUP BY s.payment_method
  ),
  cancelled_totals AS (
    SELECT
      COUNT(*)::int AS count,
      COALESCE(SUM(s.total_minor), 0::bigint) AS total_minor
    FROM scoped s
    WHERE s.status = 'cancelled'
  )
  SELECT jsonb_build_object(
    'groups',
      CASE
        WHEN p_include_groups THEN COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'status', g.status,
                'payment_method', g.payment_method,
                'count', g.count,
                'total_minor', g.total_minor::text
              )
              ORDER BY g.status, g.payment_method
            )
            FROM groups g
          ),
          '[]'::jsonb
        )
        ELSE '[]'::jsonb
      END,
    'totals_by_payment_method',
      CASE
        WHEN p_include_collected_totals THEN COALESCE(
          (
            SELECT jsonb_object_agg(
              t.payment_method::text,
              jsonb_build_object(
                'count', t.count,
                'total_minor', t.total_minor::text
              )
            )
            FROM collected_totals t
          ),
          '{}'::jsonb
        )
        ELSE '{}'::jsonb
      END,
    'cancelled_in_range',
      (
        SELECT jsonb_build_object(
          'count', c.count,
          'total_minor', c.total_minor::text
        )
        FROM cancelled_totals c
      ),
    'movements',
      COALESCE(
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'booking_id', m.booking_id,
              'public_code', m.public_code,
              'space_id', m.space_id,
              'space_name', m.space_name,
              'player_id', m.player_id,
              'player_display_name', m.player_display_name,
              'starts_at', m.starts_at,
              'ends_at', m.ends_at,
              'status', m.status,
              'payment_method', m.payment_method,
              'total_minor', m.total_minor::text,
              'currency', m.currency,
              'updated_at', m.updated_at
            )
            ORDER BY m.starts_at DESC, m.booking_id DESC
          )
          FROM movement_rows m
        ),
        '[]'::jsonb
      )
  );
$$;