# Testing strategy

Latest results: [assessment-evidence/test-results.md](assessment-evidence/test-results.md) (**166 automated tests, all passing**; API coverage 86% statements, Python 85%).

## Pyramid
| Layer | Tooling | What it proves |
|---|---|---|
| Unit / contract | Vitest (shared), pytest | RBAC map, state machine, money rounding, pricing parity fixture (same JSON tested in TS **and** Python), feed parsing, guardrails |
| API / integration | Vitest + Supertest against **real PostgreSQL** (fresh DB per run via `test/globalSetup.ts`) | every endpoint group: success, invalid input (422), authorization (401/403/404), failure paths (409/502/503) |
| Concurrency | Supertest + `Promise.all` races | last-item race (10 → 1), multi-warehouse allocation, deadlock-free multi-line carts, coupon cap race, concurrent duplicate webhooks/refunds, concurrent expiry workers |
| Worker | Vitest + BullMQ + Redis | outbox relay exactly-once under two concurrent relays, unroutable topics, retry → dead-letter, idempotent notification |
| AI service | pytest + HTTPX ASGI + real pgvector + **fake Express** (enforces the same ownership rules) | retrieval tenant/role isolation, revocation, re-index, resumable ingestion, SSE stream, refusal, injection, PII, provider outage/circuit breaker, budget, agent states, four-eyes, idempotent writes, step budget, MCP |
| Frontend | Vitest + React Testing Library | form validation with shared schemas, error/loading/empty states, streaming assistant, cancellation, provider-down UX |
| End-to-end | Playwright (desktop Chrome + Pixel 7) against the running stack | customer register → browse → cart → checkout (coupon) → sandbox payment → warehouse ships → delivered → tracking → return request; seller product creation with validation; admin review + approval; authz block; AI answer with sources; mobile navigation |
| AI evaluation | `python -m app.evals.run` (golden_v1, 33 cases, thresholds) | quality + safety regression gate |
| Performance | autocannon, checkout burst, EXPLAIN | throughput/latency, contention correctness, index effectiveness |
| Resilience | `tests/incidents/drills.mjs --infra` | 12 failure scenarios including real DB/Redis/AI outages |

## Handbook test areas (Assessment 12) → tests
| Area | Test |
|---|---|
| Overselling / concurrent checkout | `concurrency.test.ts`, `checkout-burst.mjs`, drill 1 |
| Abandoned carts | `reservations.test.ts` › abandoned carts flagged once and revived |
| Discount abuse | `checkout.test.ts` › per-user limit, global cap (incl. concurrent), min subtotal, expiry, seller scope, percent cap |
| Duplicate webhooks | `payments.test.ts` (6 concurrent identical events, re-emitted ids, bad/stale signatures, tampering), `fulfilment.test.ts` (carrier dedupe) |
| Refunds | `returns-refunds.test.ts` (full flow, concurrent duplicates, balance bound, provider failure) |
| Partial fulfilment | `fulfilment.test.ts` (partial shipments, over-fulfilment blocked, out-of-order carrier events) |
| Seller isolation | `authorization.test.ts`, `settlements-reviews.test.ts`, AI `test_role_and_tenant_isolation` |

## Running
```bash
# JS (needs PostgreSQL with pgvector + Redis; TEST_DATABASE_URL defaults to postgres://postgres:postgres@localhost:5432/marketsphere_test)
npm test                                   # api, worker, shared, web
npm run test:coverage -w @marketsphere/api
# Python (AI_TEST_DATABASE_URL defaults to …/marketsphere_ai_test)
cd apps/ai-service && pytest -q --cov=app
# E2E (stack running on :3000/:4000/:8000; CHROME_PATH optional)
npm run e2e
# AI eval gate (seeded DB)
npm run eval:ai
```
The test databases are **dropped and recreated** on every run, so never point them at real data. Debug failing API tests with `TEST_LOG_LEVEL=error npx vitest run <file>`.
