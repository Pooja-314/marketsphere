# Assessment evidence matrix & scorecard

Evidence files in this folder: `test-results.md` · `e2e-playwright-run.txt` · `ai-eval-report.md/json` · `ai-integration-smoke.txt` · `incident-drills-run.txt` · `performance-results.md` · `backup-restore-verification.txt` · `screenshots/`. Everything listed as *executed* was actually run in the build environment. Items that could not run there are marked **not executed** and explained in [../known-limitations.md](../known-limitations.md).

## Evidence matrix (15 assessments)

| # | Assessment | Implemented features | Key source files | Tests | Docs | Evidence | Remaining limitations |
|---|---|---|---|---|---|---|---|
| 1 | Storefront & seller UI (+AI UX) | Landing w/ CSS-3D hero, search/filter/sort/pagination, product detail, cart, server-priced checkout, sandbox pay w/ countdown, tracking timeline, returns, reviews, account/seller application; seller, warehouse, support, admin dashboards (live charts); streaming assistant (cancel, history, sources, feedback/correction); agent-assisted return w/ confirmation | `apps/web/src/app/**`, `components/store/Assistant.tsx`, `components/charts`, `lib/api.ts`, `app/api/session/*` | 15 RTL + 9 Playwright (desktop + mobile) | README, demo-checklist | screenshots/, e2e run | narrated video to record; no formal WCAG audit |
| 2 | Commerce backend APIs (+LLM APIs) | Auth, sellers, catalog/variants, cart, checkout, orders + state machine, coupons, returns, refunds, reviews, settlements, disputes, support, analytics, ops; AI gateway w/ flags, limits, SSE proxy | `apps/api/src/modules/*`, `services/*` | 71 Vitest/Supertest (86% stmts) | docs/api, architecture | test-results.md | automatic promotions not applied in checkout (coupons are) |
| 3 | Commerce database model (+AI data model) | 40+ tables, FKs, uniques, partial uniques, CHECKs, generated tsvector, HNSW vectors, ledger, reservations, outbox, audit; tenant/role-scoped documents with revocation/retention | `apps/api/db/migrations/*.sql`, `db/migrate.ts`, `db/seed.ts` | schema-guard test, concurrency/constraint tests, retrieval isolation tests | docs/database (ER diagrams) | restore-verify invariants | Prisma replaced by pg + SQL (ADR-001) |
| 4 | Marketplace security (+AI security) | scrypt, rotating refresh w/ reuse detection, lockout, RBAC + ownership (404), validation, rate limits, Helmet/CORS, safe uploads, audit, secret validation; AI: injection screen, indirect-injection sanitiser, PII redaction, output sanitisation, scoped retrieval, tool allowlist, four-eyes approvals | `lib/tokens.ts`, `middleware/*`, `adapters/storage.ts`, `ai-service/app/guardrails.py`, `security.py` | auth (8), authorization (7), platform (17), AI security tests, evals I/P | docs/security.md, docs/ai threat model | drills 8–9 | no third-party pen test; virus scanning not implemented |
| 5 | Python pricing & feed engine (+data pipeline) | Pricing/promotions/commission (half-up integer maths), feed parse/validate/normalise/dedupe/group w/ row errors; knowledge pipeline: ingest, normalise, dedupe by hash, chunk, embed w/ throttle retry, checkpoint/resume, re-index, soft delete; versioned dataset v1 | `app/pricing`, `app/feeds`, `app/rag/pipeline.py`, `data/` | pricing parity (shared fixture), 14 feed tests, pipeline resume/throttle tests | docs/ai, data README | test-results.md | single currency; promotions only via Python quote API |
| 6 | FastAPI recommendation service (+model/retrieval service) | similar (cosine + co-purchase), personal (weighted profile vector), category, explained popularity fallback; Pydantic contracts, DI, async I/O, semaphore, timeouts, retries, circuit breaker, per-user limits, budget, metrics, evidence metadata | `app/recommendations`, `app/main.py`, `app/llm/providers.py` | 6 rec/API tests + assistant tests | docs/ai | drill 10, eval E01–E03 | small synthetic signal set; hash embeddings |
| 7 | Inventory reservation engine (+stateful agent) | Conditional-UPDATE reservation under row lock, deadlock-free ordering, expiry/release w/ SKIP LOCKED, ledgered idempotent movements, order transitions; agent state machine w/ checkpoints, step budget, HITL, idempotent writes | `services/inventory.ts`, `services/orders.ts`, `ai-service/app/agent/workflow.py` | concurrency (4), reservations (4), payments (6), agent (11) | architecture/concurrency.md, docs/ai | burst 100/20, drills 1–2, live smoke | single-warehouse allocation per line |
| 8 | Third-party integrations (+tool calling/MCP) | Payment/shipping/email/storage adapters behind interfaces; HMAC signatures w/ replay window; dedupe by provider event id; resilient fetch (timeouts, bounded retries, idempotent-only); 6 typed tools w/ scopes/timeouts/output validation; MCP JSON-RPC (read-only) | `apps/api/src/adapters/*`, `ai-service/app/tools.py`, `app/mcp.py` | payments, fulfilment, MCP, tool tests | docs/api (sandbox table), docs/ai tools | drills 3–6 | **sandbox only**; email console + local storage (no SMTP/S3 adapters) |
| 9 | Docker environment (+AI runtime) | Multi-stage non-root images w/ tini; compose: postgres(pgvector), redis, migrate+seed job, api, worker, ai-service, web; health/readiness, volumes, internal networks, resource limits, graceful shutdown, mock-provider default; prod overlay + nginx | `docker-compose*.yml`, `infra/docker/*`, `apps/ai-service/Dockerfile` | compose config validation; production-mode native run of container commands | README, docs/deployment | — | **images not built here** (Docker Hub blocked by sandbox network) |
| 10 | Git collaboration (+versioned prompts) | Feature branches + `--no-ff` merges, conventional commits, PR template (migration + prompt sections), CODEOWNERS, branch-protection script, issue template; prompts with owner/version/rationale/changelog, rollback by id | `.github/*`, `CONTRIBUTING.md`, `prompts/*.yaml`, `infra/scripts/protect-main.sh` | prompt registry test | CONTRIBUTING, docs/ai | `git log --graph` | **local merges, not reviewed GitHub PRs**; repo not yet pushed |
| 11 | CI/CD (+AI quality gates) | lint/typecheck, API+worker tests on services, web tests+build, pytest, AI eval gate, gitleaks/npm audit/pip-audit/Trivy/CodeQL, docker builds, compose e2e; GHCR publish → staging smoke → approval-gated prod w/ backup + rollback | `.github/workflows/{ci,deploy,codeql}.yml` | actionlint clean | docs/deployment | every CI command executed locally | **workflows not executed** (no GitHub repo/runner) |
| 12 | Commerce test suite (+AI eval) | Overselling, abandoned carts, discount abuse, duplicate webhooks, refunds, partial fulfilment, seller isolation, concurrent checkout; AI golden dataset w/ thresholds, rubric | `apps/*/test`, `apps/web/e2e`, `app/evals/*` | **166 automated tests**, 33 eval cases | docs/testing.md, docs/ai/rubric.md | test-results.md, ai-eval-report.md | eval scores reflect the mock provider |
| 13 | API documentation (+AI API docs) | OpenAPI 3.1 (97 ops, examples, errors, rate limits, idempotency), Swagger UI, Postman, webhook contracts, AI OpenAPI, tool JSON schemas, sequence diagrams | `apps/api/openapi/openapi.yaml`, `docs/api/*`, `docs/ai/tool-schemas.json` | route-coverage test (fails on undocumented routes) | docs/api, docs/ai | — | — |
| 14 | Deployment (+AI observability) | Deployment-ready: TLS nginx, CDN-friendly caching, private networks, backups w/ verified restore, monitoring/alerts (incl. AI latency, cost, fallback), staging/prod, flags, prompt rollback, budgets | `docker-compose.prod.yml`, `infra/nginx`, `infra/scripts/backup.sh`, `infra/monitoring/*`, `deploy.yml` | backup/restore run | docs/deployment | backup-restore-verification.txt | **not deployed, no live URL** (no credentials) |
| 15 | Incident simulation (+agentic incident) | 12 automated drills (oversell, stale stock, duplicate webhook, payment/order mismatch, shipping callback, duplicate refund, slow search, unauthorized access, AI kill switch, AI outage, Redis/worker outage, DB outage); runbooks w/ RCA; AI post-mortem; 2 real fixes found by drills | `tests/incidents/drills.mjs`, `docs/incidents/README.md` | 12/12 drills | docs/incidents | incident-drills-run.txt, performance-results.md | drills run locally, not in a shared staging env |

## Scorecard (evidence-based, not inflated)

Scoring dimensions per assessment: functional 30 · architecture 25 · code quality 15 · testing 15 · documentation/demo 15.

| Assessment | Max | Evidence-based estimate | Main deductions / missing requirements |
|---|---:|---:|---|
| 1. Storefront & seller UI | 100 | 90 | demo video not recorded; no formal accessibility audit |
| 2. Commerce backend APIs | 100 | 93 | promotions engine not wired into checkout |
| 3. Commerce database model | 100 | 93 | ORM deviation (justified) |
| 4. Marketplace security | 100 | 90 | no external pen test; no upload malware scan; revocation nuance across replicas during Redis outage |
| 5. Python pricing & feed engine | 100 | 90 | single currency/simple tax |
| 6. FastAPI recommendation service | 100 | 88 | small synthetic dataset; lexical (hash) embeddings by default |
| 7. Inventory reservation engine | 100 | 95 | per-line single-warehouse allocation |
| 8. Commerce third-party integrations | 100 | 82 | sandbox only (allowed when labelled); email and storage adapters are dev-only |
| 9. Docker marketplace environment | 100 | 82 | images not built in this environment (needs a run on your machine/CI) |
| 10. Git collaboration & reviews | 100 | 70 | no real GitHub PRs/reviews or protected branch yet |
| 11. Marketplace CI/CD | 100 | 75 | workflows have never run; no CI evidence yet |
| 12. Commerce test suite | 100 | 94 | AI evals measured with the mock provider |
| 13. Marketplace API documentation | 100 | 93 | — |
| 14. Marketplace deployment | 100 | 62 | **no live HTTPS deployment** (acceptance requires it) |
| 15. Marketplace incident simulation | 100 | 93 | drills run locally rather than in staging |
| **TOTAL** | **1500** | **1290 (86%)** | below the 1,350 target. The gap is almost entirely steps that need your accounts |

### Highest-impact remaining work (requires your GitHub / cloud access)
| Step | Effort | Assessments lifted | Estimated gain |
|---|---|---|---|
| Push the repo to GitHub, run `protect-main.sh`, and land the next changes through real PRs with reviews | ~1 h | 10 | +15–18 |
| Let CI run (fix anything environment-specific), keep the green run + artifacts as evidence | ~1 h | 11, 9, 12 | +15–20 |
| `docker compose up -d --build` locally (proves images) | 15 min | 9 | +8–10 |
| Deploy to one VM with a domain + Let's Encrypt (follow docs/deployment), screenshot HTTPS + restore drill | 2–3 h | 14, 15 | +20–26 |
| Record the 12-minute demo (docs/demo-checklist.md) | 30 min | 1, all doc scores | +3–5 |

Completing the first four steps should bring the evidence-based estimate to roughly **1,350–1,370**.
