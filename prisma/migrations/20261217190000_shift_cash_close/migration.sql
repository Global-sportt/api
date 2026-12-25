-- Cierre con efectivo contado y retiros de caja del turno.
ALTER TABLE "shift_closes"
  ADD COLUMN "opening_cash_minor" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "cash_sales_minor" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "withdrawals_total_minor" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "refunds_total_minor" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "shift_total_minor" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "profit_minor" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "expected_cash_minor" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "verified_opening_cash_minor" BIGINT,
  ADD COLUMN "counted_cash_minor" BIGINT,
  ADD COLUMN "cash_difference_minor" BIGINT;

ALTER TABLE "shift_closes"
  ADD CONSTRAINT "shift_closes_verified_opening_cash_minor_check"
  CHECK ("verified_opening_cash_minor" >= 0) NOT VALID,
  ADD CONSTRAINT "shift_closes_counted_cash_minor_check"
  CHECK ("counted_cash_minor" >= 0) NOT VALID;

-- La API anterior omite el total de caja. Impedir que confirme cierres sin
-- arqueo durante la actualización de permisos o una reversión de imagen.
ALTER TABLE "shift_closes" ALTER COLUMN "shift_total_minor" DROP DEFAULT;

CREATE TABLE "shift_withdrawals" (
  "id" UUID NOT NULL,
  "shift_id" UUID NOT NULL,
  "establishment_id" UUID NOT NULL,
  "opening_version" INTEGER NOT NULL CHECK ("opening_version" > 0),
  "amount_minor" BIGINT NOT NULL,
  "withdrawn_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "recorded_by_user_id" UUID NOT NULL,
  "withdrawn_by_user_id" UUID,
  "withdrawn_by_name" TEXT,
  "idempotency_key" VARCHAR(200) NOT NULL,
  "request_hash" TEXT NOT NULL,
  CONSTRAINT "shift_withdrawals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "shift_withdrawals_amount_minor_check" CHECK ("amount_minor" > 0),
  CONSTRAINT "shift_withdrawals_taker_check" CHECK (
    "withdrawn_by_user_id" IS NOT NULL OR ("withdrawn_by_name" IS NOT NULL AND length(btrim("withdrawn_by_name")) > 0)
  )
);

CREATE UNIQUE INDEX "shift_withdrawals_retry_key"
  ON "shift_withdrawals"("shift_id", "recorded_by_user_id", "idempotency_key");
CREATE INDEX "shift_withdrawals_shift_id_withdrawn_at_idx"
  ON "shift_withdrawals"("shift_id", "withdrawn_at");
CREATE INDEX "shift_withdrawals_establishment_id_withdrawn_at_idx"
  ON "shift_withdrawals"("establishment_id", "withdrawn_at");

ALTER TABLE "shift_withdrawals"
  ADD CONSTRAINT "shift_withdrawals_shift_id_establishment_id_fkey"
  FOREIGN KEY ("shift_id", "establishment_id") REFERENCES "shifts"("id", "establishment_id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "shift_withdrawals"
  ADD CONSTRAINT "shift_withdrawals_establishment_id_fkey"
  FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "shift_withdrawals"
  ADD CONSTRAINT "shift_withdrawals_recorded_by_user_id_fkey"
  FOREIGN KEY ("recorded_by_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "shift_withdrawals"
  ADD CONSTRAINT "shift_withdrawals_withdrawn_by_user_id_fkey"
  FOREIGN KEY ("withdrawn_by_user_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
