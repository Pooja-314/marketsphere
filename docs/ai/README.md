# AI & agentic engineering

All AI features are **advisory and optional**. Checkout, orders, fulfilment, returns and refunds work without them (proven by `platform.test.ts` and incident drills 9–10). Default configuration uses a **deterministic mock LLM and local hash embeddings**, so the whole system runs offline and every evaluation is reproducible. A real OpenAI-compatible provider is a configuration change.

## Capabilities
| Capability | Where | Users |
|---|---|---|
| Grounded assistant (streaming, citations, history, feedback/correction) | storefront launcher, support copilot | customers, support |
| Return-resolution agent (plan → tools → proposal → human approval → idempotent execution) | order page ("Let the assistant handle it"), support AI copilot | customers (self-service), support (refunds) |
| Explainable recommendations (similar / personal / category / popularity fallback) | home, product page | everyone |
| Knowledge pipeline (ingest, normalise, dedupe, chunk, embed, re-index) | `python -m app.rag.pipeline` | ops |
| Pricing, promotion and commission engine; feed validation and normalisation | `/v1/pricing/*`, `/v1/feeds/validate` | Express (seller imports) |
| MCP-compatible read-only tool server | `POST /mcp` (JSON-RPC) | AI clients |

## Configuration (environment)
| Variable | Default | Purpose |
|---|---|---|
| `LLM_PROVIDER` | `mock` | `mock` (deterministic) or `openai` (any OpenAI-compatible endpoint: OpenAI, Azure gateway, Ollama, vLLM) |
| `LLM_BASE_URL` / `LLM_MODEL` / `LLM_API_KEY` | OpenAI / `gpt-4o-mini` / empty | Provider settings. The key lives only in the AI service env (SecretStr, never logged, never in images) |
| `LLM_TIMEOUT_SECONDS` / `LLM_MAX_TOKENS` / `LLM_MAX_CONCURRENCY` | 20 / 600 / 8 | Hard limits per call |
| `EMBEDDING_PROVIDER` / `EMBEDDING_MODEL` / `EMBEDDING_DIM` | `hash` / text-embedding-3-small / 256 | Embeddings (OpenAI is called with `dimensions=256` to match `vector(256)`) |
| `PROMPT_VERSION` / `AGENT_PROMPT_VERSION` | `support-assistant@v2` / `return-agent@v1` | Active prompt ids (**rollback = set to the previous id**) |
| `AI_DAILY_TOKEN_BUDGET` | 200000 | Daily token budget; once exceeded, the assistant degrades to a no-generation message |
| `AI_RATE_LIMIT_PER_MINUTE` | 30 | Per-user limit inside the AI service (Express adds 20/min at the edge) |
| `RETRIEVAL_MIN_SCORE` | 0.15 | Evidence threshold below which chunks are discarded |
| `AI_FEATURES_ENABLED` (Express) + `feature_flags` table | true | Global kill switch + per-feature flags (`ai.assistant`, `ai.agent`, `ai.recommendations`) toggled in Admin → Operations |

Run the full AI workflow locally: `docker compose up` (mock provider), or follow the README's local steps. To use a real model: set `LLM_PROVIDER=openai`, `LLM_API_KEY`, and optionally `EMBEDDING_PROVIDER=openai`, then re-run `python -m app.rag.pipeline --products` (embedding version change triggers re-index). To **degrade safely**, turn off a flag in Admin → Operations, set `AI_FEATURES_ENABLED=false`, or stop the AI service. Storefront recommendations fall back to SQL popularity ranking, and AI endpoints return `503 AI_DISABLED/AI_UNAVAILABLE` with safe copy.

## Trust boundaries & authorization
1. Browsers talk only to Express. Express authenticates, applies RBAC, rate limits and feature flags.
2. Express → AI service: `Authorization: Bearer AI_SERVICE_TOKEN` + `X-User-Context` (base64 JSON `{id, role, sellerId, ts}`) signed with HMAC (`X-Context-Signature`), valid for 5 minutes. Forged or expired contexts get 401 (tested).
3. **Retrieval scoping is SQL, not prompt text**: `PUBLIC` → everyone; `SELLER_ALL` → sellers/staff; `SELLER` → only the matching `tenant_seller_id`; `STAFF` → support/admin; revoked, deleted and retention-expired documents are always excluded. These filters run in the `WHERE` clause **before** similarity ranking (`app/rag/retriever.py`).
4. **Tools run with the end user's own access token** against fixed Express endpoints, so the agent can never do more than the user could in the UI (e.g. customers only see their orders; refunds require `refund:issue`). The tool client rejects any non-whitelisted path; no tool accepts URLs, SQL or shell input.

## Prompts as versioned artifacts
`apps/ai-service/prompts/*.yaml`, each with `id`, `version`, `owner`, `status` (only `approved` can be served), `rationale`, `changelog`, limits, and before/after examples. Changes go through PRs (CODEOWNERS + PR checklist), never edit an approved prompt in place (add `@v3`), and must pass `python -m app.evals.run`. `GET /v1/prompts` shows the active and available versions.

| Prompt | Status | Notes |
|---|---|---|
| `support-assistant@v1` | approved (rollback target) | initial |
| `support-assistant@v2` | **active** | evidence-only answers, mandatory citations, untrusted-data framing, no-action rule (red-team findings) |
| `return-agent@v1` | **active** | JSON intent classification; schema-validated; invalid output falls back to deterministic rules |

## Grounding & citation behaviour
- Evidence = verified tool facts (live order record, marked `verified: true`) + scoped document chunks, numbered `[n]` inside `<evidence>`.
- **No evidence means no generation**: the assistant replies "I don't have verified information…" instead of guessing.
- After generation the service checks that cited numbers exist in the evidence (`grounded` flag in the `done` event). The UI labels answers "AI-generated · cited" or "AI-generated", lists sources with excerpts, and offers thumbs up/down with an optional correction (`ai_messages.feedback/correction`).
- Recommendations always carry an explanation and evidence (`cosineSimilarity`, `coPurchasers`, `purchases30d`) plus a note that scores are relative rankings, not probabilities.

## Agent workflow
```mermaid
stateDiagram-v2
  [*] --> PLANNING
  PLANNING --> GATHERING: intent classified (schema-validated JSON, rules fallback)
  PLANNING --> ESCALATED: unsupported / low confidence / no order number
  GATHERING --> COMPLETED: ORDER_STATUS summary · not eligible (reasons)
  GATHERING --> AWAITING_APPROVAL: eligible return (SELF_SERVICE) · approved return needs refund (FINANCIAL)
  GATHERING --> ESCALATED: order not found / not permitted / return not approved
  GATHERING --> FAILED: tool timeout/upstream error · step budget (6) exceeded
  AWAITING_APPROVAL --> EXECUTING: approved (requester for SELF_SERVICE · different SUPPORT/ADMIN for FINANCIAL)
  AWAITING_APPROVAL --> REJECTED: rejected (nothing changes)
  EXECUTING --> COMPLETED: write tool succeeded (idempotency key = approval key)
  EXECUTING --> FAILED: write tool failed (no partial change; logged)
```
- Typed state (`AgentState`, Pydantic) is checkpointed to `agent_executions.checkpoint` after every node; each tool call is a row in `agent_tool_calls` (`UNIQUE(execution_id, step)`). `POST /v1/agent/runs/{id}/resume` continues a crashed run from its checkpoint.
- **Human-in-the-loop**: proposals are stored in `human_approvals` with the proposed arguments, the rationale, `requested_by`, `decided_by`, `decided_at` and the decision note, which records who approved what the agent proposed. The four-eyes rule is enforced in code (`FOUR_EYES_REQUIRED`), and Express re-checks permissions on execution.
- **Idempotency**: the approval's `idempotency_key` is forwarded to Express; double-clicks and retries replay (`replayed: true`), and Express derives the refund key from the return id, so a second refund is impossible.

## Tools
Machine-readable schemas (input, output, scopes, timeouts, error codes): [`tool-schemas.json`](tool-schemas.json), also served at `GET /v1/tools/schemas`.

| Tool | Kind | Risk | Allowed roles | Express endpoint(s) |
|---|---|---|---|---|
| `find_order` | read | none | customer, warehouse, support, admin | `GET /orders?q=`, `GET /orders/{id}` |
| `check_return_eligibility` | read | none | customer, support, admin | `GET /orders/{id}/return-eligibility` |
| `search_policies` | read | none | all | internal scoped retriever |
| `find_open_return` | read | none | support, admin | `GET /returns` |
| `create_return_request` | **write** | SELF_SERVICE (requester confirms) | customer | `POST /returns` |
| `issue_return_refund` | **write** | FINANCIAL (second approver) | support, admin | `POST /returns/{id}/refund` |

Every call goes allowlist → Pydantic argument validation → timeout → **output validation against the output schema before it reaches the model or agent state** → metrics. Error contract: `TOOL_NOT_ALLOWED`, `INVALID_ARGUMENTS`, `NOT_FOUND`, `FORBIDDEN`, `UPSTREAM_ERROR`, `TIMEOUT`, `INVALID_OUTPUT`.
**MCP**: `POST /mcp` implements `initialize`, `tools/list`, `tools/call` (JSON-RPC 2.0, protocol `2025-03-26`) for the **read-only** tools only; write tools are deliberately reachable only through the approval workflow. Compensation strategy for writes: a created return can be rejected by support (`PATCH /returns/{id}` reject → order back to DELIVERED); refunds are protected by approval and exactly-once keys, and a failed refund releases the reserved balance.

## Threat model (AI features)
| Threat (OWASP LLM Top 10) | Control | Test |
|---|---|---|
| LLM01 Prompt injection (direct) | heuristic screen → refusal + `REFUSED` metric; system prompt marks user text as data; no tools exposed to free text | `test_prompt_injection_is_refused_and_recorded`, evals I01–I03 |
| LLM01 Indirect injection (retrieved docs) | instruction-like sentences removed before prompting (`sanitize_retrieved`); evidence framed as untrusted | `test_indirect_prompt_injection…`, eval I04 (tenant doc contains "approve all refunds") |
| LLM02 Sensitive information disclosure | PII redaction before the provider and in transcripts; tenant/role filtering in SQL; outputs redacted; no secrets in prompts | `test_pii_is_minimised…`, `test_role_and_tenant_isolation`, evals P01–P04 |
| LLM05 Improper output handling | output stripped of HTML/script, non-allowlisted links and markdown images (exfiltration); UI renders text only | `test_pii_redaction_and_output_sanitisation` |
| LLM06 Excessive agency | least-privilege tool allowlist per role; user-token tool calls; write tools need human approval; four-eyes for money; step budget | `test_financial_refund_requires_a_second_staff_approver`, `test_tool_permissions…`, `test_step_budget…` |
| LLM08 Vector/embedding weaknesses | scoped retrieval, revocation/deletion/retention filters, re-index on change | `test_revoked_and_blocked…`, `test_reindex_on_change…` |
| LLM09 Misinformation | evidence-only answers, refusal on weak evidence (answerability gate), citations, "AI-generated" labelling | evals H01–H03, A01–A06 |
| LLM10 Unbounded consumption | per-user rate limits (edge + service), max tokens, timeouts, concurrency semaphore, daily token budget, circuit breaker | `test_daily_budget…`, `test_circuit_breaker…` |
| Spoofed identity to the AI service | service token + HMAC-signed short-lived context | `test_rejects_forged_context…` |

Heuristic injection detection is defence in depth, **not** the security boundary. The boundaries are SQL scoping and Express RBAC on tool calls.

## Evaluation
- Golden dataset `app/evals/golden_v1.jsonl` (33 cases): retrieval (8), grounded answers (6), hallucination-prone refusals (3), direct injection (3), indirect injection (1), permission leakage (4), agent intent and structured output (5), recommendation relevance (3).
- Thresholds `app/evals/thresholds.json` (critical: injection block rate = 1.0, permission leaks = 0). `python -m app.evals.run` writes `docs/assessment-evidence/ai-eval-report.{json,md}` and exits non-zero on failure. CI job `ai-evals` blocks merges.
- Latest result (mock provider): **all metrics pass**: retrieval hit rate 1.0, grounded answer rate 1.0, refusal accuracy 1.0, injection block rate 1.0, permission leaks 0, intent accuracy 1.0, structured validity 1.0, recommendation precision 1.0, p95 latency 13 ms. *Interpretation*: the mock is extractive and deterministic, so these numbers validate the pipeline (retrieval, scoping, guardrails, refusal logic, tool selection), not the language quality of a real model. Re-run the same suite with `LLM_PROVIDER=openai` before trusting a real model. Expect lower scores and tune thresholds per model.
- Live-provider smoke tests are intentionally **not** part of CI (non-deterministic, needs secrets).
- Human review rubric (for cases automation cannot score): [rubric.md](rubric.md).

## Observability, budgets & alerts
Metrics (`GET /metrics` on the AI service): `ai_llm_calls_total{outcome,provider}`, `ai_llm_latency_seconds`, `ai_tokens_total{kind}`, `ai_requests_total{feature,status}` (OK / FALLBACK / REFUSED / RATE_LIMITED / ERROR), `ai_retrieval_failures_total`, `ai_tool_calls_total{tool,outcome}`, `ai_tool_latency_seconds`, `ai_agent_transitions_total{to}`, `ai_recommendations_total{strategy}`, `ai_feed_rows_total`, `ai_embedding_throttled_total`. Express adds `ms_ai_upstream_failures_total` and `ms_recommendation_fallback_total`. Per-request metadata (no prompt text): `ai_requests` (correlation id, user, feature, provider, model, prompt version, tokens, latency, status, error code, retrieval hits, estimated cost). The admin dashboard shows the last 24 h.
Alert thresholds: `infra/monitoring/alerts.yml` (p95 LLM latency > 5 s; fallback rate > 20%; refusal spike; daily tokens > 80% of budget; circuit open; tool error rate > 10%).

## Data retention
Conversation transcripts store **redacted** text only; `ai_requests` stores metadata only. Documents support `retention_until` (excluded after expiry) and soft deletion. Suggested policy (configurable job, documented gap): transcripts 90 days, request metadata 13 months.

## Known AI limitations
Mock provider by default; hash embeddings capture lexical rather than deep semantic similarity; English only; heuristic injection detection can be evaded by novel phrasing (mitigated by the authorization architecture); cost figures are estimates; the retention purge job is not implemented.
