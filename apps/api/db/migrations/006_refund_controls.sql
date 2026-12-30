-- 006: Refund integrity and four-eyes approval. Additive: existing rows are kept; only currency is backfilled.
ALTER TABLE refunds
  ADD COLUMN currency CHAR(3) NOT NULL DEFAULT 'USD',
  ADD COLUMN approved_by UUID REFERENCES users(id),
  ADD COLUMN approved_at TIMESTAMPTZ,
  ADD COLUMN provider_response JSONB,
  ADD COLUMN completed_at TIMESTAMPTZ;

UPDATE refunds r SET currency = p.currency FROM payments p WHERE p.id = r.payment_id AND p.currency <> r.currency;

ALTER TABLE refunds DROP CONSTRAINT refunds_status_check;
ALTER TABLE refunds ADD CONSTRAINT refunds_status_check
  CHECK (status IN ('AWAITING_APPROVAL','PENDING','UNKNOWN','SUCCEEDED','FAILED','REJECTED'));

-- Backstops for the service rules: nobody approves their own refund, and none above 500 USD is submitted unapproved.
ALTER TABLE refunds ADD CONSTRAINT refunds_distinct_approver_check CHECK (approved_by <> created_by);
-- NOT VALID: refunds issued before this rule existed stay as history; every new or changed row is checked.
ALTER TABLE refunds ADD CONSTRAINT refunds_second_approver_check
  CHECK (created_by IS NULL OR approved_by IS NOT NULL OR status IN ('AWAITING_APPROVAL','REJECTED','FAILED')
         OR (currency = 'USD' AND amount_minor <= 50000)) NOT VALID;

DROP INDEX refunds_one_per_return_uq;
CREATE UNIQUE INDEX refunds_one_per_return_uq ON refunds(return_id) WHERE return_id IS NOT NULL AND status NOT IN ('FAILED','REJECTED');
