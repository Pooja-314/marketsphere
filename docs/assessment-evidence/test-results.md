# Automated test results — 2026-12-12

All suites executed in the build environment (PostgreSQL 16 + pgvector, Redis 7, Node 22, Python 3.13, Chrome).

| Suite | Tool | Tests | Result | Coverage |
|---|---|---:|---|---|
| Commerce API (auth, RBAC, catalog, cart, checkout, coupons, inventory, concurrency, payments, webhooks, returns, refunds, fulfilment, settlements, reviews, security hardening, AI degradation, OpenAPI coverage, schema guards) | Vitest + Supertest, real PostgreSQL | 71 | ✅ all passed | 86.0% statements · 80.4% branches · 90.9% functions |
| Background worker (outbox relay, idempotent jobs, retry → dead-letter) | Vitest + BullMQ + Redis | 5 | ✅ all passed | — |
| Shared contracts (RBAC map, state machine, money, schemas) | Vitest | 5 | ✅ all passed | — |
| AI & pricing service (pricing parity, feeds, retrieval scoping, guardrails, assistant, agent, MCP, recommendations, health) | pytest + HTTPX (ASGI), real PostgreSQL + pgvector | 61 | ✅ all passed | 85% statements |
| Frontend components (forms, primitives, product card, timeline, assistant streaming/cancel/fallback) | Vitest + React Testing Library | 15 | ✅ all passed | — |
| End-to-end journeys (customer register→return, warehouse fulfilment, seller, admin, authorization, AI, mobile) | Playwright (Chrome) against the running stack | 9 | ✅ all passed (2 consecutive runs) | — |
| **Total automated tests** | | **166** | ✅ | |

Additional executed verification:
- AI evaluation golden_v1 (33 cases): all thresholds met — see `ai-eval-report.md` (mock provider).
- 12 incident drills incl. real PostgreSQL / Redis / AI-service outages — see `incident-drills-run.txt`.
- Load + contention tests — see `performance-results.md`.
- Backup → restore → integrity verification — see `backup-restore-verification.txt`.
- Live Express ↔ FastAPI ↔ Express-tools integration smoke — see `ai-integration-smoke.txt`.

Reproduce: `npm test` (all JS suites), `cd apps/ai-service && pytest`, `npm run e2e` (stack running), `npm run eval:ai`.
