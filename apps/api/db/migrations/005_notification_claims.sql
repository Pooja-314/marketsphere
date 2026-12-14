-- 005: Add atomic notification claim state ('SENDING', claimed_at, claim_token) so concurrent workers
-- cannot independently send the same notification without holding a DB transaction open across email I/O.
ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS claim_token UUID;

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_status_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_status_check
  CHECK (status IN ('PENDING','SENDING','SENT','FAILED'));

CREATE INDEX IF NOT EXISTS notifications_sending_claimed_idx
  ON notifications(claimed_at)
  WHERE status = 'SENDING';
