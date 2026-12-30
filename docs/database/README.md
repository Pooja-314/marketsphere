# Database

PostgreSQL 16 is the system of record. Schema lives in `apps/api/db/migrations/*.sql` (forward-only, checksummed). Money is stored as `BIGINT` minor units; identifiers are UUIDs; timestamps are `timestamptz` (a trigger maintains `updated_at`).

## ER diagram (commerce core)

```mermaid
erDiagram
  roles ||--o{ role_permissions : grants
  permissions ||--o{ role_permissions : in
  roles ||--o{ users : "role"
  users ||--o| sellers : "becomes"
  users ||--o{ seller_applications : submits
  seller_applications ||--o{ seller_documents : has
  users ||--o{ refresh_tokens : "rotating family"
  sellers ||--o{ products : lists
  categories ||--o{ products : classifies
  categories ||--o{ categories : parent
  products ||--|{ product_variants : "SKUs"
  products ||--o{ product_images : has
  product_variants ||--o{ inventory : "per warehouse"
  warehouses ||--o{ inventory : stores
  product_variants ||--o{ stock_ledger : movements
  users ||--o{ carts : owns
  carts ||--o{ cart_items : contains
  product_variants ||--o{ cart_items : "added"
  users ||--o{ orders : places
  coupons ||--o{ orders : "applied"
  orders ||--|{ order_items : lines
  orders ||--o{ order_status_history : transitions
  order_items ||--o| inventory_reservations : reserves
  sellers ||--o{ order_items : "sells"
  orders ||--o{ payments : "paid by"
  payments ||--o{ refunds : "refunded via"
  orders ||--o{ shipments : "shipped in"
  shipments ||--|{ shipment_items : contains
  shipments ||--o{ shipping_events : "carrier events"
  orders ||--o{ returns : "returned via"
  returns ||--|{ return_items : contains
  returns ||--o| refunds : "refund"
  order_items ||--o| commissions : "commission"
  settlements ||--o{ commissions : settles
  sellers ||--o{ settlements : "paid out"
  products ||--o{ reviews : "reviewed"
  order_items ||--o{ reviews : "verified purchase"
  orders ||--o{ disputes : disputed
  coupons ||--o{ coupon_redemptions : redeemed
  users ||--o{ notifications : receives
  users ||--o{ audit_logs : "acts"
```

## ER diagram (AI data model)

```mermaid
erDiagram
  sellers ||--o{ documents : "tenant (SELLER scope)"
  documents ||--|{ document_chunks : "chunks + vector(256)"
  products ||--o| product_embeddings : "vector(256)"
  users ||--o{ ai_conversations : has
  ai_conversations ||--|{ ai_messages : contains
  users ||--o{ ai_requests : "metadata only"
  users ||--o{ agent_executions : starts
  agent_executions ||--o{ agent_tool_calls : "checkpointed steps"
  agent_executions ||--o{ human_approvals : "proposed actions"
```

## Integrity is enforced in the database (not only in code)

| Rule | Mechanism |
|---|---|
| Stock never negative / never over-reserved | `CHECK (on_hand >= 0)`, `CHECK (reserved >= 0)`, `CHECK (reserved <= on_hand)` |
| Order totals are consistent | `CHECK (total = subtotal − discount + shipping + tax)`, `CHECK (discount <= subtotal)`, `CHECK (refunded <= total)` |
| Line totals are consistent | `CHECK (line_total = unit_price × quantity − discount)`; `fulfilled_qty`, `refunded_qty <= quantity` |
| Never refund more than captured | `CHECK (payments.refunded_minor <= amount_minor)` |
| One successful payment per order | partial unique index `payments(order_id) WHERE status='SUCCEEDED'` |
| One refund per return | partial unique index `refunds(return_id) WHERE status NOT IN ('FAILED','REJECTED')` |
| Two people for refunds above 500 USD | `CHECK refunds_second_approver_check`, `CHECK (approved_by <> created_by)` (006) |
| A return is `REFUNDED` only after a succeeded refund | trigger `returns_refunded_needs_refund` (006) |
| Webhook events processed once | `UNIQUE (provider, event_id)` on `payment_events` and `shipping_events` |
| One active cart per user | partial unique `carts(user_id) WHERE status='ACTIVE'` |
| One open seller application per user | partial unique `seller_applications(user_id) WHERE status='PENDING'` |
| Coupon cap | `CHECK (redeemed_count <= max_redemptions)`, percent ≤ 90 |
| Settlement maths | `CHECK (net = gross − commission − refunds)`, `UNIQUE (seller_id, period_start, period_end)` |
| Commission bounds | `CHECK (commission_bps BETWEEN 0 AND 5000)`; `net = gross − commission` |
| Ledger idempotency | `UNIQUE stock_ledger.idempotency_key` |
| Valid enumerations | `CHECK (status IN (...))` on every state column |
| Tenant-scoped AI documents | `CHECK (access_scope <> 'SELLER' OR tenant_seller_id IS NOT NULL)` |
| Safe uploads | `CHECK (mime_type IN (pdf, png, jpeg))`, `CHECK (size_bytes <= 5 MB)` |

Soft deletion: `users.deleted_at` (partial unique email), `products.deleted_at` (order history keeps references), `documents.deleted_at/revoked_at` (excluded from retrieval).

## Indexes (driven by query patterns)

| Query | Index |
|---|---|
| Storefront search | `GIN(products.search_tsv)` (generated, weighted title/brand/description) + `GIN(title gin_trgm_ops)` for partial matches. EXPLAIN evidence: 0.8 ms vs 13.3 ms at 50k rows |
| Category browsing | `products(category_id, status) WHERE deleted_at IS NULL` |
| Customer order history | `orders(customer_id, created_at DESC)` |
| Expiry sweeper | `orders(reservation_expires_at) WHERE status='PENDING_PAYMENT'`, `inventory_reservations(expires_at) WHERE status='ACTIVE'` |
| Outbox relay | `outbox_events(id) WHERE status='PENDING'` |
| Seller dashboards | `order_items(seller_id)`, `commissions(seller_id, status)` |
| Audit search | `audit_logs(entity_type, entity_id)`, `(actor_id, created_at DESC)` |
| Vector search | `HNSW (embedding vector_cosine_ops)` on chunks and product embeddings |

## Transactions & locking
See [../architecture/concurrency.md](../architecture/concurrency.md). Summary: checkout, payment processing, refunds (two phases), returns, shipments and settlements each run in a single transaction, lock rows in a fixed order and keep external calls outside the transaction.

## Migrations workflow
```bash
npm run db:migrate          # applies new files in order inside a transaction each; advisory lock 727001
npm run db:seed             # idempotent demo data (refuses in production unless SEED_ALLOW_PRODUCTION=true)
```
- Add a **new** numbered file (`004_xxx.sql`). Editing an applied file is detected by checksum and aborts startup.
- Migrations are reviewed in PRs (CODEOWNERS on `apps/api/db/migrations/`; PR checklist item).
- Production: `deploy.yml` takes a backup immediately before deploying because migrations are forward-only. Recovery from a bad migration = forward-fix migration, or restore from the pre-deploy backup.

Applied migrations: `001_init.sql` (commerce), `002_ai.sql` (pgvector, documents, conversations, agent, approvals, feature flags), `003_feeds.sql` (feed batches).

## Seed data
`apps/api/db/seed.ts` creates roles/permissions, 1 admin, 1 warehouse operator, 2 support agents, 12 customers, 3 approved sellers (+1 pending application), 8 categories, 2 warehouses, 24 products / 39 SKUs with ledgered stock, 2 coupons. It then generates order history **through the real services** (checkout → signed payment webhook → shipments → carrier webhooks): 34 orders across all lifecycle states, plus synthetic browsing events for recommendations. Timestamps are back-dated for realistic charts. All of it is synthetic.

## Migration tracking on manually provisioned databases
See [migration-baseline.md](migration-baseline.md) for `db:status`, `db:baseline` and the safeguards in the runner and seed.
