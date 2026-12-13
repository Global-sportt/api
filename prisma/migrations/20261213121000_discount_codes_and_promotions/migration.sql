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
