-- Card payments through the DaviPay gateway, plus the payout ledger.
--
-- One `booking_payments` row per attempt keeps the full split: the booking
-- value the venue must receive, the platform fee it registers, the estimated
-- gateway commission and the total charged to the customer. `reference` is
-- unique and travels as the gateway invoice; `provider_transaction_id` is
-- unique so a repeated webhook cannot be processed twice.
--
-- No card data is stored: the card form belongs to the gateway, so there is
-- no PAN, expiry or CVC column anywhere in this schema.
--
-- `settlements` groups paid attempts into a payout batch with its date and
-- bank reference, so the out-of-band transfer to the venue is recorded in
-- the database instead of a parallel spreadsheet.

-- CreateEnum
CREATE TYPE "CardPaymentStatus" AS ENUM ('pending', 'paid', 'declined', 'failed', 'paid_unmatched');

-- CreateEnum
CREATE TYPE "SettlementStatus" AS ENUM ('pending', 'paid');

-- CreateTable
CREATE TABLE "booking_payments" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "provider_ref" TEXT,
    "provider_transaction_id" TEXT,
    "status" "CardPaymentStatus" NOT NULL DEFAULT 'pending',
    "provider_status" TEXT,
    "currency" TEXT NOT NULL,
    "booking_amount_minor" BIGINT NOT NULL,
    "platform_fee_minor" BIGINT NOT NULL,
    "gateway_fee_estimated_minor" BIGINT NOT NULL,
    "gateway_fee_reported_minor" BIGINT,
    "total_minor" BIGINT NOT NULL,
    "checkout_session_id" TEXT,
    "settlement_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "booking_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settlements" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "status" "SettlementStatus" NOT NULL DEFAULT 'pending',
    "reference" TEXT,
    "amount_minor" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "paid_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "settlements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "booking_payments_reference_key" ON "booking_payments"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "booking_payments_provider_ref_key" ON "booking_payments"("provider_ref");

-- CreateIndex
CREATE UNIQUE INDEX "booking_payments_provider_transaction_id_key" ON "booking_payments"("provider_transaction_id");

-- CreateIndex
CREATE INDEX "booking_payments_establishment_id_status_idx" ON "booking_payments"("establishment_id", "status");

-- CreateIndex
CREATE INDEX "booking_payments_booking_id_idx" ON "booking_payments"("booking_id");

-- CreateIndex
CREATE INDEX "booking_payments_settlement_id_idx" ON "booking_payments"("settlement_id");

-- CreateIndex
CREATE UNIQUE INDEX "settlements_reference_key" ON "settlements"("reference");

-- CreateIndex
CREATE INDEX "settlements_establishment_id_status_idx" ON "settlements"("establishment_id", "status");

-- AddForeignKey
ALTER TABLE "booking_payments" ADD CONSTRAINT "booking_payments_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_payments" ADD CONSTRAINT "booking_payments_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_payments" ADD CONSTRAINT "booking_payments_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "settlements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
