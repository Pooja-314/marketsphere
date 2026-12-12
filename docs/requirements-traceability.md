# Requirements traceability matrix

| ID | Requirement (handbook / brief) | Implementation | Verification |
|---|---|---|---|
| R1 | 5 roles with permissions + resource-level authorization | `packages/shared/src/roles.ts`, `middleware/auth.ts`, ownership checks in modules | `authorization.test.ts`, drill 8, e2e authz |
| R2 | Registration, login, hashing, access/refresh rotation, revocation, logout, reset | `modules/auth.ts`, `lib/tokens.ts`, `lib/password.ts`, BFF cookie | `auth.test.ts` (8) |
| R3 | Seller onboarding + document upload + approval | `modules/sellers.ts`, `adapters/storage.ts` | `catalog-sellers.test.ts`, e2e admin |
| R4 | Catalog, categories, variants/SKUs, images, search/filter | `modules/catalog.ts`, FTS + trigram indexes | `catalog-sellers.test.ts`, e2e search |
| R5 | Cart, checkout, discounts/coupons | `modules/cart.ts`, `services/orders.ts`, `services/pricing.ts` | `checkout.test.ts` |
| R6 | Concurrency-safe reservation, expiry, release | `services/inventory.ts`, `expireReservations` | `concurrency.test.ts`, `reservations.test.ts`, burst, drill 1 |
| R7 | Orders with explicit state transitions | `packages/shared/src/orderStates.ts`, `transition()` | `fulfilment.test.ts` (409) |
| R8 | Payments via sandbox, idempotent webhooks | `adapters/payment.ts`, `services/payments.ts`, `modules/webhooks.ts` | `payments.test.ts`, drill 3/4 |
| R9 | Shipping sandbox, partial fulfilment, callbacks | `adapters/shipping.ts`, `services/shipping.ts` | `fulfilment.test.ts`, drill 5 |
| R10 | Returns & refunds (idempotent) | `services/returns.ts`, `services/refunds.ts` | `returns-refunds.test.ts`, drill 6 |
| R11 | Reviews & ratings (verified purchase) | `modules/reviews.ts` | `settlements-reviews.test.ts` |
| R12 | Commissions & settlements | `services/pricing.ts`, `services/settlements.ts` | `settlements-reviews.test.ts` |
| R13 | Notifications | outbox → worker `notification.send` | `worker.test.ts` |
| R14 | Disputes, support tickets, customer lookup | `modules/support.ts` | e2e/UI, audit |
| R15 | Admin: users, moderation, analytics, audit | `modules/admin.ts`, `modules/analytics.ts` | `platform.test.ts` dashboards |
| R16 | Normalised schema, FKs, uniques, CHECKs, indexes, transactions, soft delete | `db/migrations/*.sql` | schema-guard test, docs/database |
| R17 | Rate limiting, CORS, headers, validation, audit, no secret leakage | middleware, `config.ts`, logger redaction | `platform.test.ts` |
| R18 | Python pricing & feed engine | `apps/ai-service/app/pricing`, `app/feeds` | `test_pricing_feeds.py` (parity fixture) |
| R19 | FastAPI recommendations with explainable fallback | `app/recommendations` | `test_recommendations_api.py`, drill 10 |
| R20 | Background jobs: retries, DLQ, idempotency, logging | `apps/worker/src/jobs.ts` | `worker.test.ts`, drill 11 |
| R21 | Third-party adapters: abstraction, signatures, retries, timeouts, idempotency | `adapters/*`, `resilientFetch.ts` | payments/fulfilment tests |
| R22 | Next.js UI for all roles, responsive, states | `apps/web` | RTL tests, Playwright (desktop + mobile) |
| R23 | Docker Compose: health/readiness, volumes, deps, shutdown, migrations, seed | `docker-compose*.yml`, Dockerfiles | config validated; prod-mode run |
| R24 | CI/CD: lint, typecheck, tests, build, security, deploy w/ approval & rollback | `.github/workflows/*` | actionlint |
| R25 | API docs: OpenAPI, Swagger, Postman | `openapi.yaml`, `/api/docs`, Postman | `openapi-coverage.test.ts` |
| R26 | Deployment docs: HTTPS, proxy, backups, monitoring, recovery | `docs/deployment`, nginx, scripts | backup/restore run |
| R27 | Incident simulation with RCA | `docs/incidents`, `tests/incidents/drills.mjs` | 12/12 drills |
| AI1 | AI UX: streaming, cancel, history, sources, feedback, degrade | `components/store/Assistant.tsx` | RTL tests, e2e AI |
| AI2 | LLM service boundary: provider-agnostic, versioned prompts, limits, retries, metadata, correlation ids | `app/llm/*`, `ai_requests` | `test_assistant.py` |
| AI3 | Tenant/role-aware retrieval, re-index, revocation | `app/rag/*`, `002_ai.sql` | `test_retrieval_guardrails.py` |
| AI4 | AI security: injection, exfiltration, output, approvals | `app/guardrails.py`, approvals | tests + evals I/P cases |
| AI5 | Reproducible data pipeline (versioned dataset, resumable) | `app/rag/pipeline.py`, `data/knowledge/v1` | resumable/throttle tests |
| AI6 | FastAPI AI service: contracts, DI, concurrency, rate limits, fallback, evidence metadata | `app/main.py`, `ResilientLLM` | tests |
| AI7 | Stateful bounded agent with checkpoints + HITL + idempotency | `app/agent/workflow.py` | `test_agent_mcp.py`, live smoke |
| AI8 | Tool calling + MCP adapter | `app/tools.py`, `app/mcp.py`, `docs/ai/tool-schemas.json` | `test_agent_mcp.py` |
| AI9 | Containerised AI runtime, mock provider, externalised config | `apps/ai-service/Dockerfile`, compose | compose config |
| AI10 | Versioned prompts/agents under review, eval command, rollback | `prompts/`, PR template, CODEOWNERS | registry test |
| AI11 | CI quality gates for AI | `ci.yml` › `ai-evals` | eval report |
| AI12 | Evaluation harness + golden dataset + rubric | `app/evals/*`, `docs/ai/rubric.md` | `ai-eval-report.md` |
| AI13 | AI API docs incl. tool schemas, sequence diagram | `docs/ai`, `ai-service.openapi.json` | — |
| AI14 | AI observability, flags, rollback, budgets | metrics, `alerts.yml`, feature flags | drill 9 |
| AI15 | AI incident exercise | `docs/incidents` AI-PM-001 | drills 9–10, tests |
