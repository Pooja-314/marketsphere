# API documentation

| Artifact | Location |
|---|---|
| OpenAPI 3.1 (commerce API, 97 operations) | `apps/api/openapi/openapi.yaml`, served at `GET /api/v1/openapi.json`, Swagger UI at **`/api/docs`** |
| OpenAPI (AI & pricing service) | `docs/api/ai-service.openapi.json` (FastAPI-generated) |
| Postman collection (v2.1) | `docs/api/MarketSphere.postman_collection.json` (run "Log in" first; the token is captured automatically) |
| Agent tool JSON schemas | `docs/ai/tool-schemas.json` |

The OpenAPI file and the Postman collection are generated from one route table (`infra/scripts/gen_api_docs.py`). `test/openapi-coverage.test.ts` fails if a route exists without documentation or vice versa, and CI fails if the generated files are stale.

## Conventions
- Base path `/api/v1` (URL versioning). JSON only, `Content-Type: application/json`, bodies up to 100 kB (webhooks 256 kB, uploads 5 MB).
- Success: `{ "data": …, "meta"?: { page, pageSize, total, totalPages } }`.
- Error: `{ "error": { "code": "OUT_OF_STOCK", "message": "human readable", "details"?: …, "requestId": "…" } }`. There are never stack traces. Every response carries `X-Request-Id` (send your own to correlate).
- Money: integer minor units (`priceMinor: 34900` = $349.00).
- Pagination: `?page=1&pageSize=20` (max 100).
- Auth: `Authorization: Bearer <access token>` (15 min). Refresh with `POST /auth/refresh` (single-use, rotating).

## Common status codes
| Code | Meaning | Example `error.code` |
|---|---|---|
| 400 | Malformed request / bad signature | `MALFORMED_JSON`, `INVALID_SIGNATURE`, `INVALID_ID` |
| 401 | Missing, expired or revoked token | `UNAUTHORIZED` |
| 403 | Role lacks the permission | `FORBIDDEN` |
| 404 | Not found **or not yours** (no existence oracle) | `NOT_FOUND` |
| 409 | Business conflict | `OUT_OF_STOCK`, `INVALID_STATE_TRANSITION`, `REFUND_EXCEEDS_BALANCE`, `INSUFFICIENT_STOCK` |
| 413 | Payload too large | `PAYLOAD_TOO_LARGE`, `FILE_TOO_LARGE` |
| 422 | Validation / business rule | `VALIDATION_FAILED`, `COUPON_LIMIT_REACHED`, `RETURN_NOT_ELIGIBLE` |
| 423 | Account temporarily locked | `ACCOUNT_LOCKED` |
| 429 | Rate limited (`Retry-After`) | `RATE_LIMITED` |
| 502/503 | Provider failed / AI unavailable | `REFUND_PROVIDER_FAILED`, `REFUND_OUTCOME_UNKNOWN`, `AI_UNAVAILABLE`, `AI_DISABLED` |

## Rate limits
Global 600 req/min/IP · auth 10/min per IP+email · checkout 20/min · AI 20/min/user · uploads 10/min · feeds 5/min. Redis-backed (shared across replicas), with an in-process fallback when Redis is down. Headers: `RateLimit-Limit`, `RateLimit-Remaining`, `Retry-After`.

## Idempotency
`Idempotency-Key` (8–100 chars `[A-Za-z0-9_:-]`) is **required** on:
`POST /orders`, `POST /orders/{id}/shipments`, `POST /inventory/adjustments`, `POST /refunds`.
Replaying a key returns the original resource (200) instead of repeating the operation. Return refunds (`POST /returns/{id}/refund`) are idempotent by return id. After a **declined** refund the same request makes a new attempt.

## Refund rules
Enforced in `apps/api/src/services/refunds.ts`, the single path for return, goodwill, AI and system refunds.
- Above 500 USD (counted per order over refunds one person issued alone), or in any other currency, a refund stays `AWAITING_APPROVAL` (202) until a different SUPPORT/ADMIN user calls `POST /refunds/{id}/decision`. An AI refund already approved by a second person counts as approved.
- Goodwill (`POST /refunds`) is limited to 15% of the amount originally paid, summed per order. There is no exception.
- Only a provider confirmation makes a refund `SUCCEEDED` and its return `REFUNDED`. No answer = `UNKNOWN` (502 `REFUND_OUTCOME_UNKNOWN`): the amount stays reserved and `POST /refunds/{id}/recheck` looks the refund up by its provider reference or, without one, repeats the request with the same key while the provider still remembers it (then 409 `REFUND_NEEDS_MANUAL_REVIEW`).
- The requester may decline their own waiting refund but not approve it. A retry after a provider decline needs a fresh approval.

## Worked example: checkout to delivery
```http
POST /api/v1/cart/items           {"variantId":"…","quantity":1}
POST /api/v1/cart/quote           {"country":"US","couponCode":"WELCOME10"}
POST /api/v1/orders               Idempotency-Key: 7d1c…   {"shippingAddress":{…},"couponCode":"WELCOME10"}
→ 201 {"data":{"orderNumber":"MS-100035","status":"PENDING_PAYMENT","totalMinor":15491,"reservationExpiresAt":"…","payment":{"providerPaymentId":"pi_…","sandbox":true}}}
→ 409 {"error":{"code":"OUT_OF_STOCK","message":"Sorry — AUR-CHRONO-LTD just sold out…","details":{"sku":"AUR-CHRONO-LTD","requested":1,"available":0}}}
POST /api/v1/payments/sandbox/confirm   {"orderId":"…","outcome":"success"}     # sandbox only: emits a signed webhook
POST /api/v1/orders/{id}/shipments      Idempotency-Key: …   {"items":[{"orderItemId":"…","quantity":1}]}   # warehouse
POST /api/v1/shipments/sandbox/{tracking}/events {"status":"DELIVERED"}            # sandbox carrier
POST /api/v1/returns                    {"orderId":"…","items":[…],"reason":"Arrived scratched"}
```

## Webhook contracts

### Payment provider → `POST /api/v1/webhooks/payments/{provider}`
Header `MS-Signature: t=<unix>,v1=<hex HMAC-SHA256(PAYMENT_WEBHOOK_SECRET, "<t>.<raw body>")>`. The signature is checked against the **raw bytes**, with a 5-minute tolerance (replay protection) and a constant-time comparison.
```json
{ "id": "evt_9f2…", "type": "payment.succeeded", "created": 1765560000,
  "data": { "paymentId": "pi_a1b2c3", "amountMinor": 15491, "currency": "USD" } }
```
Responses: `200 {"duplicate":false,"action":"order_paid"}` · replay → `200 {"duplicate":true}` · amount mismatch → `200 {"action":"amount_mismatch"}` (recorded, not applied) · captured after expiry → `200 {"action":"auto_refund"}` · bad signature → `400 INVALID_SIGNATURE`.
Types: `payment.succeeded`, `payment.failed`, `refund.succeeded` (needs `refundId`; confirms a refund the provider first reported as pending → `refund_confirmed`).

### Carrier → `POST /api/v1/webhooks/shipping/{provider}`
Same signature scheme with `SHIPPING_WEBHOOK_SECRET`.
```json
{ "id": "shpevt_SBX1A2B_DELIVERED_…", "trackingNumber": "SBX1A2B3C4D5E6", "status": "DELIVERED", "occurredAt": "2026-12-12T10:00:00Z" }
```
Statuses: `IN_TRANSIT`, `OUT_FOR_DELIVERY`, `DELIVERED`, `EXCEPTION`, `RETURNED`. Deduplicated by `id`. Events that would move a shipment backwards are recorded and ignored (`{"applied":false,"reason":"stale (out-of-order) event"}`). When all of an order's shipments are delivered, the order becomes `DELIVERED`.

## State machines
Order: `PENDING_PAYMENT → PAID → PROCESSING → (PARTIALLY_SHIPPED →) SHIPPED → DELIVERED → RETURN_REQUESTED → PARTIALLY_REFUNDED/REFUNDED`; `PENDING_PAYMENT → CANCELLED` (cancel/expiry). The source of truth is `packages/shared/src/orderStates.ts`; illegal moves return `409 INVALID_STATE_TRANSITION`, and every transition is written to `order_status_history`.
Return: `REQUESTED → APPROVED | REJECTED`; `APPROVED → RECEIVED (restocks) → REFUNDED` (refund allowed from APPROVED or RECEIVED).

## Sandbox vs real integrations
| Adapter | Implementation | Production status |
|---|---|---|
| Payments | `SandboxPaymentProvider`: deterministic ids from idempotency keys, signed events, forced-failure switch | **Sandbox only.** A Stripe adapter would implement the same `PaymentProvider` interface |
| Shipping | `SandboxShippingProvider`: deterministic tracking numbers, signed events | **Sandbox only** |
| Email | `ConsoleEmailProvider`: structured log with masked recipient | **Not sending email**; SMTP/SES adapter is a documented gap |
| Object storage | `LocalStorage`: server-generated keys, path-traversal guard, 0600 files | Local disk; S3 adapter is a documented gap |
| LLM | `MockProvider` (deterministic) / `OpenAICompatibleProvider` | Real provider is implemented but only exercised with mocks in tests (no API key available) |

Sandbox simulator endpoints (`/payments/sandbox/confirm`, `/shipments/sandbox/*`) return 404 in production unless `SANDBOX_TOOLS=true`.

## AI endpoints (via Express)
`POST /ai/assistant/chat` (SSE: `meta`, `token`…, `sources`, `error`, `done`), `GET /ai/conversations[/{id}]`, `POST /ai/messages/{id}/feedback`, `POST /ai/agent/runs`, `GET /ai/agent/runs/{id}`, `POST /ai/agent/runs/{id}/confirm`, `GET /ai/approvals`, `GET /recommendations`. Behaviour, scopes, versions and limits: [docs/ai](../ai/README.md).
