ALTER TABLE billing_campaigns
  ADD COLUMN periodicity "BillingPeriodicity",
  ADD COLUMN show_on_recovery BOOLEAN NOT NULL DEFAULT FALSE,
  ADD CONSTRAINT recovery_offer_audience CHECK (NOT show_on_recovery OR recovered_only);
