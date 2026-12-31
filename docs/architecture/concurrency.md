# Concurrency & idempotency design

## Inventory model
`inventory(variant_id, warehouse_id, on_hand, reserved)` with `CHECK (on_hand >= 0)`, `CHECK (reserved >= 0)` and `CHECK (reserved <= on_hand)`. **available = on_hand − reserved**. Every movement appends to `stock_ledger` with a `UNIQUE idempotency_key`; `on_hand` always equals the sum of `on_hand_delta` (checked by reconciliation).

| Movement | on_hand | reserved | Ledger key |
|---|---|---|---|
| Reserve at checkout | — | +q | `reserve:{order_item_id}` |
| Payment captured | −q | −q | `sale:{reservation_id}` |
| Expire / cancel unpaid | — | −q | `release:{reservation_id}` |
| Receipt / damage / count | ±q (never below reserved) | — | `adj:{actor}:{Idempotency-Key}` |
| Return received | +q | — | `restock:{return_id}:{order_item_id}` |

## Why the last unit cannot be sold twice
```sql
WITH target AS (
  SELECT warehouse_id FROM inventory
  WHERE variant_id = $1 AND on_hand - reserved >= $2
  ORDER BY on_hand - reserved DESC, warehouse_id LIMIT 1
  FOR UPDATE)
UPDATE inventory SET reserved = reserved + $2
FROM target WHERE variant_id = $1 AND warehouse_id = target.warehouse_id AND on_hand - reserved >= $2
RETURNING ...
```
Under READ COMMITTED, transaction B blocks on the row lock held by A. When A commits, PostgreSQL re-evaluates B's predicate against the **new** row version (EvalPlanQual). `on_hand - reserved >= 1` is now false, so B updates 0 rows and the API returns `409 OUT_OF_STOCK` with `{sku, requested, available}`. The whole checkout transaction rolls back, so the loser leaves no order, no reservation and no coupon redemption behind. The `CHECK` constraint is a storage-level backstop even for buggy future code (tested by writing an invalid UPDATE directly).

**Deadlocks**: multi-line carts lock rows in `variant_id` order, so two carts that contain {A, B} and {B, A} cannot deadlock. The `tx()` helper also retries `40P01/40001` with bounded backoff as defence in depth.

Evidence: `apps/api/test/concurrency.test.ts` (10 buyers / 1 unit; 8 buyers / 3 units across 2 warehouses; opposite-order multi-line carts; CHECK backstop), `tests/performance/checkout-burst.mjs` (100 buyers / 20 units → exactly 20 orders), incident drill 1.

## Reservation lifetime
Unpaid orders hold stock for `RESERVATION_TTL_SECONDS` (15 min). The worker runs `expireReservations()` every 60 s using `FOR UPDATE SKIP LOCKED`, so multiple workers never double-release. Expiry cancels the order, releases stock (ledger `RELEASE`), voids the coupon redemption (decrementing the global counter) and notifies the customer. If money arrives after expiry, the webhook auto-refunds instead of resurrecting the order (incident drill 4).

## Idempotency inventory
| Operation | Mechanism | Replay result |
|---|---|---|
| Checkout | `UNIQUE (customer_id, idempotency_key)`; concurrent duplicate hits the unique index → fetch existing | same order, HTTP 200 |
| Payment webhook | `UNIQUE (provider, event_id)` inbox insert in the processing tx; plus payment status re-check for re-emitted events with new ids | `{duplicate:true}`, no side effects |
| Refund | Balance, 15% goodwill and 500 USD checks run under the payment row lock, which also reserves the amount; provider called with the row's `UNIQUE idempotency_key`; the result is recorded once (lock order payment → refund); one open or successful refund per return | same refund id; a declined attempt gets a new row and key |
| Shipment | `UNIQUE idempotency_key`; `fulfilled_qty + q <= quantity` guarded update | same shipment |
| Carrier callback | `UNIQUE (provider, event_id)`; status rank prevents regressions from late events | ignored with reason |
| Stock adjustment | ledger `UNIQUE idempotency_key` | same result, HTTP 200 |
| Settlement run | `UNIQUE (seller_id, period_start, period_end)`; commissions flip to SETTLED once | existing settlement |
| Jobs | outbox `dedupe_key` → BullMQ `jobId`; handlers check state (e.g. notification already SENT) | no duplicate email |
| Agent actions | `human_approvals.idempotency_key` forwarded to Express; decision row locked; non-PENDING approvals replay | `replayed:true` |
