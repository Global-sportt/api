ALTER TABLE "subscription_charges" ADD COLUMN "statement_fee_minor" BIGINT;
ALTER TABLE "subscription_charges" ADD CONSTRAINT "subscription_statement_fee_range"
  CHECK ("statement_fee_minor" IS NULL OR ("status"='paid' AND "currency"='COP'
    AND "statement_fee_minor" BETWEEN 0 AND "amount_minor")) NOT VALID;
