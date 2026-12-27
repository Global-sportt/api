CREATE TABLE "subscription_transfer_reports" (
  "id" UUID PRIMARY KEY,
  "period_id" UUID NOT NULL REFERENCES "subscription_periods"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "bank_reference" VARCHAR(48) NOT NULL,
  "amount_minor" BIGINT NOT NULL CHECK ("amount_minor">0),
  "currency" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending','approved','rejected','superseded')),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewed_at" TIMESTAMPTZ(6),
  CHECK (("status"='pending') = ("reviewed_at" IS NULL))
);
CREATE UNIQUE INDEX "subscription_transfer_reports_period_id_bank_reference_key" ON "subscription_transfer_reports"("period_id","bank_reference");
CREATE INDEX "subscription_transfer_reports_status_created_at_idx" ON "subscription_transfer_reports"("status","created_at");
CREATE UNIQUE INDEX "one_pending_transfer_per_period" ON "subscription_transfer_reports"("period_id") WHERE "status"='pending';
CREATE UNIQUE INDEX "one_settlement_per_bank_reference" ON "subscription_transfer_reports"("bank_reference") WHERE "status"='approved';
