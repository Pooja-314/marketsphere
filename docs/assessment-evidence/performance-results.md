# Performance evidence

Environment: 2 vCPU / 7 GB sandbox, PostgreSQL 16 + Redis 7 local, API in `NODE_ENV=production`, rate limiter disabled for the load run only. Synthetic seed catalog.

## HTTP load (autocannon, 50 connections, 10 s per scenario) — `tests/performance/load-test.mjs`

| Scenario | req/s | p50 ms | p90 ms | p97.5 ms | p99 ms | non-2xx | errors |
|---|---:|---:|---:|---:|---:|---:|---:|
| search: full-text + filters | 1064 | 44 | 61 | 74 | 80 | 0 | 0 |
| catalog: category page | 1119 | 44 | 53 | 61 | 66 | 0 | 0 |
| product detail | 1979 | 24 | 32 | 38 | 42 | 0 | 0 |
| categories | 4138 | 11 | 16 | 21 | 25 | 0 | 0 |

## Checkout burst under contention — `tests/performance/checkout-burst.mjs`

100 customers checked out the same SKU simultaneously with 20 sellable units.

- created orders: **20**, OUT_OF_STOCK (409): **80**, other errors: none
- wall time 303 ms, per-request p50 220 ms / p95 298 ms
- final stock: on_hand=20, reserved=20, invariant ok=True

## Search index evidence ("slow search" RCA) — `tests/performance/search-explain.sql`, 50,024 products
```
--- WITH full-text GIN + trigram indexes
------------------------------------------------------------------------------------------------
   ->  Bitmap Heap Scan on products (actual time=0.771..0.771 rows=1 loops=1)
         ->  Bitmap Index Scan on products_search_idx (actual time=0.760..0.760 rows=1 loops=1)
 Execution Time: 0.810 ms
----------------------------------------------------------------------------------------------------
   ->  Bitmap Heap Scan on products (actual time=2.784..2.785 rows=1 loops=1)
         ->  Bitmap Index Scan on products_title_trgm_idx (actual time=2.774..2.774 rows=1 loops=1)
 Execution Time: 2.818 ms
--- WITHOUT indexes (simulated regression: index dropped by a bad migration)
-----------------------------------------------------------------------------------------------------------------------------
   ->  Seq Scan on products (actual time=11.167..13.318 rows=1 loops=1)
 Execution Time: 13.331 ms
------------------------------------------------------------------------
   ->  Seq Scan on products (actual time=18.527..22.412 rows=1 loops=1)
 Execution Time: 22.425 ms
```
With the GIN full-text and trigram indexes the selective search runs in 0.8 ms / 2.8 ms; after a simulated index drop the same queries fall back to sequential scans (13.3 ms / 22.4 ms — 16x and 8x slower, growing linearly with catalog size). The regression test in `test/catalog-sellers.test.ts` plus `pg_indexes` checks in the incident drill guard this.
