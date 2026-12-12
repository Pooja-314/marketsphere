-- Product feed import batches. file_hash makes re-uploading the same file idempotent per seller.
CREATE TABLE feed_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id UUID NOT NULL REFERENCES sellers(id),
  file_name TEXT NOT NULL,
  file_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('COMPLETED','PARTIAL','FAILED')),
  total_rows INT NOT NULL CHECK (total_rows >= 0),
  valid_rows INT NOT NULL CHECK (valid_rows >= 0),
  invalid_rows INT NOT NULL CHECK (invalid_rows >= 0),
  created_products INT NOT NULL DEFAULT 0,
  updated_variants INT NOT NULL DEFAULT 0,
  errors JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (seller_id, file_hash),
  CHECK (valid_rows + invalid_rows = total_rows)
);
