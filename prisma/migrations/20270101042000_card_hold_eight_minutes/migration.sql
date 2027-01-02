-- Existing pending card holds use the same maximum as new reservations.
-- Keep tombstones/payment references for idempotency and late reconciliation.
UPDATE bookings
SET expires_at = LEAST(COALESCE(expires_at, created_at + INTERVAL '8 minutes'), created_at + INTERVAL '8 minutes'),
    updated_at = NOW()
WHERE payment_method = 'card' AND status = 'pending_payment';
