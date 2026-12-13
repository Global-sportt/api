-- Códigos de descuento por sede y promociones comerciales.
--
-- Un código pertenece siempre a una sede (`establishment_id`) y se consume una
-- sola vez: `booking_id` es único y queda escrito por el UPDATE condicional que
-- hace la creación de la reserva dentro de su propia transacción.

CREATE TABLE "discount_codes" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "percentage" INTEGER NOT NULL,
    "valid_from" TIMESTAMPTZ(6) NOT NULL,
    "valid_until" TIMESTAMPTZ(6) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "booking_id" UUID,
    "used_at" TIMESTAMPTZ(6),
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "discount_codes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "discount_codes_percentage_range_check"
        CHECK ("percentage" > 0 AND "percentage" <= 100),
    CONSTRAINT "discount_codes_validity_range_check"
        CHECK ("valid_until" > "valid_from"),
    CONSTRAINT "discount_codes_establishment_id_fkey"
        FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "discount_codes_created_by_user_id_fkey"
        FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "discount_codes_booking_id_fkey"
        FOREIGN KEY ("booking_id") REFERENCES "bookings"("id")
        ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "discount_codes_establishment_id_code_key"
    ON "discount_codes"("establishment_id", "code");
CREATE UNIQUE INDEX "discount_codes_booking_id_key"
    ON "discount_codes"("booking_id");
CREATE INDEX "discount_codes_establishment_id_valid_until_idx"
    ON "discount_codes"("establishment_id", "valid_until");

-- Snapshot del descuento en la reserva: código, porcentaje aplicado y monto
-- restado de la tarifa calculada por el servidor. `total_minor` pasa a ser el
-- importe final.
ALTER TABLE "bookings"
    ADD COLUMN "discount_code" TEXT,
    ADD COLUMN "discount_percent" INTEGER,
    ADD COLUMN "discount_minor" BIGINT NOT NULL DEFAULT 0;

CREATE TABLE "promotions" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "space_id" UUID,
    "discount_code_id" UUID,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "starts_at" TIMESTAMPTZ(6),
    "ends_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "promotions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "promotions_validity_range_check"
        CHECK ("ends_at" IS NULL OR "starts_at" IS NULL OR "ends_at" > "starts_at"),
    CONSTRAINT "promotions_establishment_id_fkey"
        FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "promotions_space_id_fkey"
        FOREIGN KEY ("space_id") REFERENCES "spaces"("id")
        ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "promotions_discount_code_id_fkey"
        FOREIGN KEY ("discount_code_id") REFERENCES "discount_codes"("id")
        ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "promotions_establishment_id_name_key"
    ON "promotions"("establishment_id", "name");
CREATE INDEX "promotions_establishment_id_active_idx"
    ON "promotions"("establishment_id", "active");

-- El ledger de recaudo expone el descuento guardado en la reserva. `total_minor`
-- sigue siendo el importe final cobrado; `discount_minor` es lo restado de la
-- tarifa original, de modo que original = total_minor + discount_minor. Los
-- totales por método no cambian: suman dinero realmente cobrado.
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
      s.discount_minor,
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
              'discount_minor', m.discount_minor::text,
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
