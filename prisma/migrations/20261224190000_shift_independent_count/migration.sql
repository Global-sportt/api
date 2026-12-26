ALTER TABLE "shifts"
  ADD COLUMN "cash_count_id" UUID,
  ADD COLUMN "declared_cash_minor" BIGINT,
  ADD COLUMN "declared_at" TIMESTAMPTZ(6),
  ADD CONSTRAINT "shifts_cash_count_check" CHECK (
    (cash_count_id IS NULL AND declared_cash_minor IS NULL AND declared_at IS NULL)
    OR (cash_count_id IS NOT NULL AND declared_cash_minor IS NOT NULL
        AND declared_cash_minor >= 0 AND declared_at IS NOT NULL
        AND status = 'open')
  ) NOT VALID;

ALTER TABLE "shift_closes"
  ADD COLUMN "cash_count_id" UUID,
  ADD COLUMN "declared_cash_minor" BIGINT,
  ADD COLUMN "declared_at" TIMESTAMPTZ(6),
  ADD CONSTRAINT "shift_closes_cash_count_check" CHECK (
    (cash_count_id IS NULL AND declared_cash_minor IS NULL AND declared_at IS NULL)
    OR (cash_count_id IS NOT NULL AND declared_cash_minor IS NOT NULL
        AND declared_cash_minor >= 0 AND declared_at IS NOT NULL
        AND closed_by_user_id <> responsible_user_id)
  ) NOT VALID;
