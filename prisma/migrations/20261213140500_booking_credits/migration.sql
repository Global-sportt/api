-- Cuentas por cobrar (créditos) por reserva y sede.
--
-- Invariantes que la API no puede delegar solo al servicio:
--   * un crédito pertenece a exactamente una reserva de la misma sede;
--   * los abonos son positivos y nunca superan el saldo;
--   * `paid` solo existe con saldo cero, fecha de cierre y actor de cierre;
--   * `open` no puede tener saldo cero ni cierre.
CREATE TYPE "CreditStatus" AS ENUM ('open', 'paid');

-- Clave compuesta necesaria para la FK de aislamiento multi-sede.
CREATE UNIQUE INDEX "bookings_id_establishment_id_key"
  ON "bookings"("id", "establishment_id");

CREATE TABLE "booking_credits" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "debtor_user_id" UUID NOT NULL,
    "debtor_name" TEXT,
    "debtor_national_id" TEXT,
    "space_id" UUID NOT NULL,
    "space_name" TEXT NOT NULL,
    "booking_public_code" TEXT NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "total_minor" BIGINT NOT NULL,
    "paid_minor" BIGINT NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL,
    "status" "CreditStatus" NOT NULL DEFAULT 'open',
    "closed_at" TIMESTAMPTZ(6),
    "closed_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "booking_credits_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "booking_credits_booking_id_key"
  ON "booking_credits"("booking_id");

CREATE UNIQUE INDEX "booking_credits_id_establishment_id_key"
  ON "booking_credits"("id", "establishment_id");

CREATE UNIQUE INDEX "booking_credits_booking_id_establishment_id_key"
  ON "booking_credits"("booking_id", "establishment_id");

CREATE INDEX "booking_credits_establishment_id_created_at_idx"
  ON "booking_credits"("establishment_id", "created_at");

CREATE INDEX "booking_credits_establishment_id_status_created_at_idx"
  ON "booking_credits"("establishment_id", "status", "created_at");

CREATE INDEX "booking_credits_establishment_id_debtor_national_id_idx"
  ON "booking_credits"("establishment_id", "debtor_national_id");

ALTER TABLE "booking_credits"
  ADD CONSTRAINT "booking_credits_establishment_id_fkey"
  FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Backstop de aislamiento: el par (booking_id, establishment_id) debe existir
-- en bookings. La API responde 404 antes de llegar aquí.
ALTER TABLE "booking_credits"
  ADD CONSTRAINT "booking_credits_booking_id_establishment_id_fkey"
  FOREIGN KEY ("booking_id", "establishment_id")
  REFERENCES "bookings"("id", "establishment_id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "booking_credits"
  ADD CONSTRAINT "booking_credits_debtor_user_id_fkey"
  FOREIGN KEY ("debtor_user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "booking_credits"
  ADD CONSTRAINT "booking_credits_closed_by_user_id_fkey"
  FOREIGN KEY ("closed_by_user_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "booking_credits"
  ADD CONSTRAINT "booking_credits_total_minor_check"
  CHECK ("total_minor" > 0);

ALTER TABLE "booking_credits"
  ADD CONSTRAINT "booking_credits_paid_minor_check"
  CHECK ("paid_minor" >= 0);

ALTER TABLE "booking_credits"
  ADD CONSTRAINT "booking_credits_paid_not_over_total_check"
  CHECK ("paid_minor" <= "total_minor");

-- El estado no es una etiqueta libre: se deriva del saldo.
ALTER TABLE "booking_credits"
  ADD CONSTRAINT "booking_credits_status_balance_check"
  CHECK (
    ("status" = 'open' AND "paid_minor" < "total_minor")
    OR ("status" = 'paid' AND "paid_minor" = "total_minor")
  );

ALTER TABLE "booking_credits"
  ADD CONSTRAINT "booking_credits_closed_state_check"
  CHECK (
    ("status" = 'open' AND "closed_at" IS NULL AND "closed_by_user_id" IS NULL)
    OR ("status" = 'paid' AND "closed_at" IS NOT NULL AND "closed_by_user_id" IS NOT NULL)
  );

CREATE TABLE "credit_payments" (
    "id" UUID NOT NULL,
    "credit_id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "payment_method" "PaymentMethod" NOT NULL,
    "paid_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_payments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "credit_payments_credit_id_paid_at_idx"
  ON "credit_payments"("credit_id", "paid_at");

CREATE INDEX "credit_payments_establishment_id_paid_at_idx"
  ON "credit_payments"("establishment_id", "paid_at");

ALTER TABLE "credit_payments"
  ADD CONSTRAINT "credit_payments_credit_id_establishment_id_fkey"
  FOREIGN KEY ("credit_id", "establishment_id")
  REFERENCES "booking_credits"("id", "establishment_id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "credit_payments"
  ADD CONSTRAINT "credit_payments_created_by_user_id_fkey"
  FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "credit_payments"
  ADD CONSTRAINT "credit_payments_amount_minor_check"
  CHECK ("amount_minor" > 0);
