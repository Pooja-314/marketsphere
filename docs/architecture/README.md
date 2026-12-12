# Architecture

## System context

```mermaid
flowchart TB
  subgraph Users
    C[Customer] & S[Seller] & WH[Warehouse operator] & SP[Support agent] & AD[Administrator]
  end
  Users -->|HTTPS| NGINX[nginx<br/>TLS · HSTS · rate limits · asset cache]
  NGINX --> WEB[Next.js web :3000<br/>storefront + role dashboards<br/>BFF /api/session/* httpOnly refresh cookie]
  NGINX --> API[Express API :4000<br/>/api/v1 · OpenAPI · Swagger]
  WEB -. login/refresh server-side .-> API
  subgraph Private networks
    API --> PG[(PostgreSQL 16 + pgvector<br/>system of record)]
    API --> RD[(Redis 7<br/>rate limits · token denylist · BullMQ)]
    API -->|Bearer service token<br/>HMAC-signed user context<br/>user's access token| AIS[FastAPI AI & pricing :8000]
    AIS -->|tools call back with the<br/>END USER's token| API
    AIS --> PG
    WK[Worker<br/>outbox relay · jobs · DLQ] --> PG
    WK --> RD
    WK -->|reindex| AIS
  end
  AIS -. optional .-> LLM[(OpenAI-compatible LLM<br/>mock by default)]
  API -. sandbox adapters .-> EXT[(Payment · Shipping · Email · Storage)]
```

## Service boundaries and data ownership

| Service | Responsibility | Owns (writes) | Reads |
|---|---|---|---|
| **web** (Next.js) | UI for 5 roles; BFF session routes that keep the refresh token in an `httpOnly`, `SameSite=strict` cookie | none | API only |
| **api** (Express) | Authentication, RBAC + resource authorization, catalog, sellers, cart, checkout, inventory, orders, payments, shipping, returns, refunds, reviews, coupons, settlements, disputes, analytics, ops, AI gateway | All commerce tables (`users` … `settlements`, `audit_logs`, `outbox_events`, `feature_flags`) | everything |
| **worker** (BullMQ) | Relays the transactional outbox to queues; sends notifications; expires reservations; abandons idle carts; reconciliation; triggers re-indexing; dead-letters exhausted jobs | `notifications.status`, `failed_jobs`, `outbox_events.status` (plus domain changes via the **same service functions** as the API) | commerce tables |
| **ai-service** (FastAPI) | Pricing/promotion/commission engine, feed validation and normalization, recommendations, RAG assistant, agent workflow, MCP adapter, evaluation | `documents`, `document_chunks`, `product_embeddings`, `ai_conversations`, `ai_messages`, `ai_requests`, `agent_executions`, `agent_tool_calls`, `human_approvals` | read-only: `products`, `categories`, `product_variants`, `product_events`, `sellers`, `users` (role lookup in evals) |

Rules that keep the boundaries honest:
- **The AI service never writes commerce data.** Feed imports are *validated* in Python and *applied* by Express in one transaction. Agent write-actions call Express endpoints with the acting user's token, so Express re-checks RBAC, ownership, state transitions and idempotency.
- **Pricing has two implementations by design** (checkout in TS for availability, bulk/promotions in Python). Both are tested against `packages/shared/fixtures/pricing-cases.json`; changing a rule without updating both fails CI.
- **Browsers never reach the AI service** (no published port in production; internal Docker network).

## Key flows

### Checkout and reservation (capstone)

```mermaid
sequenceDiagram
  autonumber
  participant U as Customer
  participant W as Web
  participant A as API
  participant DB as PostgreSQL
  participant P as Payment sandbox
  U->>W: Place order
  W->>A: POST /orders (Idempotency-Key)
  A->>DB: existing order for (customer, key)? → replay 200
  A->>DB: BEGIN; lock cart FOR UPDATE; price lines; lock coupon FOR UPDATE
  loop each line ordered by variant_id (deadlock-free)
    A->>DB: UPDATE inventory SET reserved=reserved+q WHERE on_hand-reserved>=q (row locked)
    alt 0 rows
      A-->>W: 409 OUT_OF_STOCK {sku, requested, available} — whole tx rolled back
    end
    A->>DB: INSERT order_item, inventory_reservation (expires +15m), stock_ledger RESERVE
  end
  A->>DB: redeem coupon, cart→CONVERTED, outbox(order.created); COMMIT
  A->>P: createIntent(idempotencyKey=order:{id}) (outside the tx)
  A-->>W: 201 order + payment intent
```

### Payment webhook (exactly-once)

```mermaid
sequenceDiagram
  autonumber
  participant P as Provider
  participant A as API
  participant DB as PostgreSQL
  participant WK as Worker
  P->>A: POST /webhooks/payments/sandbox (MS-Signature, raw body)
  A->>A: verify HMAC + 5-min timestamp window; validate schema
  A->>DB: BEGIN; INSERT payment_events ON CONFLICT (provider,event_id) DO NOTHING
  alt replayed event
    A-->>P: 200 {duplicate:true}
  end
  A->>DB: lock payment, then order (fixed order); check amount/currency
  alt order already CANCELLED (reservation expired)
    A->>DB: mark captured; outbox(payment.auto_refund) → idempotent full refund
  else normal
    A->>DB: reservations→SALE (ledger key sale:{id}), order→PAID, commissions, outbox(order.paid, notification)
  end
  A->>DB: COMMIT
  A-->>P: 200
  WK->>DB: relay outbox (SKIP LOCKED) → BullMQ jobId=dedupe_key → email, warehouse notification
```

### AI request (assistant / agent)

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant A as Express
  participant AI as FastAPI
  participant DB as pgvector
  participant L as LLM provider
  U->>A: POST /ai/assistant/chat (JWT)
  A->>A: authenticate, RBAC, feature flag, 20/min limiter
  A->>AI: service token + HMAC-signed {id, role, sellerId} + user token
  AI->>AI: rate/budget check → injection screen → PII redaction
  AI->>A: tool find_order (user's token → only their orders)
  AI->>DB: scoped similarity search (tenant/role/revocation filters IN SQL)
  alt no relevant evidence
    AI-->>U: refusal (no generation)
  else
    AI->>L: versioned prompt + numbered untrusted evidence
    L-->>AI: tokens (timeout, retry before first token, circuit breaker)
    AI-->>U: SSE meta → token… → sources → done (grounded flag, disclaimer)
  end
  AI->>DB: persist message + ai_requests metadata (no prompt text)
```

For the agent flow (proposal → human approval → idempotent execution) see [docs/ai](../ai/README.md#agent-workflow).

## Cross-cutting design

| Concern | Approach |
|---|---|
| API conventions | `/api/v1` URL versioning; `{data, meta}` envelope; `{error:{code,message,details,requestId}}`; pagination `page/pageSize≤100`; `X-Request-Id` in and out |
| Validation | Zod schemas shared by browser and server (`packages/shared`); server is authoritative; Pydantic in Python |
| Authorization | Permission map in `packages/shared/src/roles.ts` (also seeded into `roles/permissions/role_permissions`); resource checks in each service; non-owners get **404** (no existence oracle) |
| Transactions | `tx()` helper retries serialization failures/deadlocks with bounded backoff; external calls happen outside DB transactions |
| Idempotency | `Idempotency-Key` on checkout, shipments, stock adjustments, manual refunds; unique keys in `orders`, `refunds`, `stock_ledger`, `shipments`, `payment_events`, `shipping_events`, `notifications`, `outbox_events`, `human_approvals` |
| Async processing | Transactional outbox → BullMQ (5 attempts, exponential backoff) → `failed_jobs` DLQ with admin replay |
| Observability | pino JSON logs with request IDs (redacted auth headers), Prometheus `/metrics` on API and AI service, worker health with queue depths, audit log |
| Resilience | Readiness vs liveness split; Redis-down fallbacks (in-process limiter, outbox buffering); AI-down fallbacks (popularity recs, 503 with safe copy, feature flags); graceful shutdown on SIGTERM |

## Architecture decision records

### ADR-001: `pg` + SQL migrations instead of Prisma
**Context**: The brief suggested Prisma, and the handbook lets the learner choose and justify the query layer. Prisma engine binaries were blocked in the build environment, so Prisma code could not be executed or tested. **Decision**: use `node-postgres` with parameterised SQL and a checksummed, forward-only migrator with an advisory lock. **Consequences**: locking and conflict semantics (`FOR UPDATE`, conditional updates, `ON CONFLICT`, partial unique indexes, CHECKs, pgvector) are explicit and reviewed in SQL. Trade-off: no generated client types; rows are typed at the service boundary (ESLint warns on `any`).

### ADR-002: Reservation by conditional UPDATE under row lock (not optimistic version retries)
See [concurrency.md](concurrency.md). This gives deterministic winner/loser behaviour, no retry storms on hot SKUs, and the loser gets an actionable 409 immediately.

### ADR-003: Transactional outbox instead of enqueueing inside request handlers
Side effects are recorded in the same transaction as the state change, so there are no lost emails or phantom jobs, even if Redis is down (verified in incident drill 11).

### ADR-004: AI service is advisory; business decisions stay deterministic
The LLM classifies intent and composes text. Eligibility, prices, permissions and money movement come from deterministic APIs. Consequential actions need human approval.

### ADR-005: CSS 3D instead of a WebGL scene
The hero, empty states and warehouse "stock towers" use CSS perspective transforms: no ~150 kB three.js bundle, works on low-end laptops, and is static under `prefers-reduced-motion`. React Three Fiber was judged not "genuinely useful" for these visuals.

### ADR-006: BFF cookie for refresh tokens
The access token lives in memory only (15 min). The refresh token is rotated on every use, stored hashed server-side, and held in an `httpOnly` cookie scoped to `/api/session` that browser JavaScript cannot read. Reuse of a rotated token revokes the whole session family.
