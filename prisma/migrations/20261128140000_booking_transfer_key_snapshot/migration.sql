-- Frozen transfer key snapshot for the booking.
--
-- Nullable and without backfill: historical bookings keep no snapshot and the
-- instructions endpoint rejects them instead of falling back to the current
-- establishment key. The column is only written when a booking is created with
-- `payment_method = transfer` and is never updated afterwards.
ALTER TABLE "bookings" ADD COLUMN "transfer_key_snapshot" TEXT;
