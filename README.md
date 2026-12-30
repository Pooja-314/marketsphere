# MarketSphere

**A multi-vendor commerce, inventory and order platform**: a curated marketplace where independent sellers manage catalogs and stock, customers discover, buy, track and return products, warehouse operators fulfil orders, support agents resolve issues with an AI copilot, and administrators run sellers, commissions, disputes and platform health.

![Storefront](docs/assessment-evidence/screenshots/landing.png)

| Customer storefront | Admin control centre |
|---|---|
| ![Product](docs/assessment-evidence/screenshots/product-detail.png) | ![Admin](docs/assessment-evidence/screenshots/admin-full.png) |

> Educational assessment project (Orion LMS · Project 04). All data is synthetic. **Payments, shipping and email use sandbox adapters. No real money, parcels or emails move.**

---

## Problem

A marketplace has to keep several independent sellers, one shared checkout and a warehouse in agreement. The hard parts are the last unit in stock, payments that are retried, partial returns, and support staff who need help without giving an AI the power to move money.

**Demonstration video:** not published yet. The recording script is in [docs/demo-script.md](docs/demo-script.md); add the YouTube link here after uploading.

## Highlights

- **Concurrency-safe inventory**: the last unit can only be reserved once (conditional `UPDATE` under row lock plus `CHECK (reserved <= on_hand)`). Verified with 10-way, 30-way and 100-way races.
- **Exactly-once money movements**: payment webhooks are deduplicated by `(provider, event_id)` in the same transaction as their side effects, and refunds are two-phase and idempotent by key. Duplicate events never create duplicate orders, refunds, stock deductions or fulfilment.
- **Five role experiences** (customer, seller, warehouse, support, admin) in one premium emerald and gold design system, with every number coming from live APIs.
- **Python pricing & feed engine** (FastAPI) that shares a golden pricing fixture with the Express checkout, so the two implementations cannot drift.
- **Grounded AI** with authorization-aware pgvector retrieval: a streaming assistant with citations, a bounded return-resolution agent with human approval (four-eyes for refunds), MCP-compatible read-only tools, and an offline evaluation gate.
- **Operational maturity**: transactional outbox, retries and dead-letter queue, reconciliation and repair tooling, 12 passing incident drills, backups with verified restores, CI/CD with security scans.

## Architecture at a glance

```mermaid
flowchart LR
  B[Browser] -->|HTTPS| N[nginx TLS proxy]
  N --> W[Next.js web<br/>storefront + 4 dashboards<br/>BFF session cookie]
  N --> A[Express API<br/>auth · RBAC · commerce]
  W -. server-side .-> A
  A --> PG[(PostgreSQL 16<br/>+ pgvector)]
  A --> R[(Redis<br/>rate limits · queues)]
  A -->|service token +<br/>signed user context| AI[FastAPI AI & pricing]
  AI --> PG
  AI -->|user's own token:<br/>same RBAC| A
  WK[BullMQ worker<br/>outbox relay · jobs] --> PG
  WK --> R
  WK --> AI
```

Full architecture, data ownership, sequence diagrams and design decisions: **[docs/architecture](docs/architecture/README.md)**.

## Quick start (Docker)

Prerequisites: Docker 24+ with Compose v2.24+.

```bash
cp .env.example .env            # set real secrets for anything beyond local use
docker compose up -d --build    # postgres, redis, migrate+seed, api, worker, ai-service, web
docker compose ps               # wait until every service is "healthy"
```

| URL | What |
|---|---|
| http://localhost:3000 | Storefront + dashboards |
| http://localhost:4000/api/docs | Swagger UI (OpenAPI 3.1) |
| http://localhost:4000/health/ready | Readiness (DB required; Redis/AI reported as degraded) |

Stop with `docker compose down` (data kept) or `docker compose down -v` (wipe volumes).

### Demo accounts (password `Marketsphere#2026`)

| Role | Email | Lands on |
|---|---|---|
| Customer | customer@marketsphere.test | Storefront (has delivered orders, so returns can be demoed) |
| Seller | seller@marketsphere.test (Aurum Atelier) · verdant@ · northwind@ | `/seller` |
| Warehouse | warehouse@marketsphere.test | `/warehouse` |
| Support | support@marketsphere.test · support2@ (second approver) | `/support` |
| Admin | admin@marketsphere.test | `/admin` |

The SKU **AUR-CHRONO-LTD** (Emerald Chronograph, Limited Edition) has exactly **one** unit, for live demos of the last-item race.

## Local development (without Docker)

Requires Node 22, Python 3.11+, PostgreSQL 16 with the `pgvector` extension, and Redis 7.

```bash
npm ci
cp .env.example .env                       # point DATABASE_URL / REDIS_URL at your services
npm run build -w @marketsphere/shared
npm run db:migrate && npm run db:seed      # forward-only migrations + idempotent demo seed
npm run dev:api                            # :4000
npm run dev:worker                         # outbox relay + scheduled jobs (:4100 health)
(cd apps/ai-service && pip install -r requirements-dev.txt \
  && python -m app.rag.pipeline --products && uvicorn app.main:app --port 8000)
npm run dev:web                            # :3000
```

## Commands

| Task | Command |
|---|---|
| All JS tests (API, worker, shared, web) | `npm test` |
| API tests with coverage | `npm run test:coverage -w @marketsphere/api` |
| Python tests | `cd apps/ai-service && pytest` |
| End-to-end (stack running) | `npm run e2e` |
| AI evaluation gate (golden_v1) | `npm run eval:ai` |
| Incident drills (local only) | `node tests/incidents/drills.mjs [--infra]` |
| Load / contention tests | `node tests/performance/load-test.mjs` · `node tests/performance/checkout-burst.mjs` |
| Regenerate OpenAPI + Postman | `python infra/scripts/gen_api_docs.py` |
| Lint / typecheck | `npm run lint` · `npm run typecheck` · `ruff check apps/ai-service` |
| Backup / verified restore | `infra/scripts/backup.sh` · `infra/scripts/restore-verify.sh <dump>` |

## Repository layout

```
apps/
  api/          Express + TypeScript REST API (auth, RBAC, catalog, cart, checkout, inventory,
                payments, shipping, returns, refunds, settlements, analytics, ops, AI gateway)
    db/         versioned SQL migrations, migrator, seed
    openapi/    generated OpenAPI 3.1 contract
  worker/       BullMQ worker: transactional-outbox relay, notifications, expiry, reconciliation
  ai-service/   FastAPI: pricing & feed engine, recommendations, RAG assistant, agent, MCP, evals
  web/          Next.js App Router frontend (5 roles), Playwright e2e
packages/shared Zod schemas, RBAC permission map, order state machine, pricing fixture
infra/          Dockerfiles, nginx, backup/restore, doc generators, CI helpers
tests/          performance, incident drills
docs/           architecture, database, api, ai, deployment, security, incidents, evidence
```

## Documentation

| Topic | Link |
|---|---|
| Architecture, service boundaries, sequence diagrams, ADRs | [docs/architecture](docs/architecture/README.md) |
| Concurrency & idempotency design | [docs/architecture/concurrency.md](docs/architecture/concurrency.md) |
| Database ER diagram, constraints, migrations | [docs/database](docs/database/README.md) |
| API conventions, webhooks, Postman | [docs/api](docs/api/README.md) |
| AI architecture, prompts, evals, threat model | [docs/ai](docs/ai/README.md) |
| Testing strategy & results | [docs/testing.md](docs/testing.md) |
| Deployment, HTTPS, backups, monitoring | [docs/deployment](docs/deployment/README.md) |
| Security controls | [docs/security.md](docs/security.md) |
| Incident runbooks & drill results | [docs/incidents](docs/incidents/README.md) |
| Git workflow & reviews | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Known limitations (read this) | [docs/known-limitations.md](docs/known-limitations.md) |
| Assessment evidence matrix & scorecard | [docs/assessment-evidence](docs/assessment-evidence/README.md) |
| Demo recording checklist | [docs/demo-checklist.md](docs/demo-checklist.md) |

## Technology choices (and one documented deviation)

Next.js 15 (App Router) · React 19 · TypeScript · Tailwind · TanStack Query · React Hook Form + Zod · Recharts | Node 22 · Express · Zod · pino | Python · FastAPI · Pydantic · psycopg 3 | PostgreSQL 16 + pgvector · Redis 7 · BullMQ | Vitest · Supertest · React Testing Library · pytest · HTTPX · Playwright | Docker · GitHub Actions.

**Query layer: `pg` + versioned SQL migrations instead of Prisma.** The handbook lets the learner choose and justify the query layer. Prisma's engine binaries could not be downloaded in the build environment, so Prisma code could not have been tested, and shipping untested ORM code would break the "no unverified claims" rule. Raw parameterised SQL is also the better fit for this domain: the critical paths depend on `SELECT … FOR UPDATE`, conditional `UPDATE … WHERE on_hand - reserved >= $qty`, `ON CONFLICT DO NOTHING` inboxes, partial unique indexes, `CHECK` constraints, generated `tsvector` columns and pgvector, all of which are explicit and reviewable in SQL. Every query uses bound parameters, so there is no string interpolation of user input. See [ADR-001](docs/architecture/README.md#adr-001-pg--sql-migrations-instead-of-prisma).

## AI evaluation: mock and live results are different things

The 100 % scores in the repository come from the **mock** model. They show that the pipeline works, not how good a real model's answers are. No live run has been recorded yet.

```bash
cd apps/ai-service
# LLM_PROVIDER=openai, LLM_BASE_URL, LLM_MODEL, LLM_API_KEY, EMBEDDING_PROVIDER=openai, EMBEDDING_MODEL, EMBEDDING_DIM=256
python -m app.evals.run --out ../../docs/evidence/ai-eval-live-<date>
```

The command re-embeds the documents and products before it starts. Chat and embeddings use the same `LLM_BASE_URL`, so the provider must offer both. The report names the provider and embeddings it used.

## Security

Role checks in the API, not only in the interface; signed user context between services; retrieval filtered by permission; refunds need a second staff member. Details: [docs/security.md](docs/security.md).

## What is simulated

| Area | Status | What it really does |
|---|---|---|
| Checkout, stock, orders, settlements | Real | PostgreSQL transactions and constraints |
| Payments, shipping | **Simulated** | Sandbox adapters with deterministic references |
| Email | **Simulated** | Written to the log |
| File storage | Real, local disk | No S3 adapter; uploads are not virus-scanned |
| LLM | **Simulated** by default | Deterministic mock. Any OpenAI-compatible provider can be configured. |
| Embeddings | **Simulated** by default | Word hashing. It matches words, not meaning. |
| Return agent | Real workflow | The model only classifies the request. Every write needs a person's approval. |

## Limitations

See [docs/known-limitations.md](docs/known-limitations.md).
