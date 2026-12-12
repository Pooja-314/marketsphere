# Demo recording checklist (≈ 12 minutes)

Prep: `docker compose up -d --build` (or local stack) · fresh seed · two browsers (normal + private) · screen at 1440×900 · terminal with `docker compose logs -f api`.

| # | Scene | Show | Proves |
|---|---|---|---|
| 1 | Architecture (1 min) | README diagram → docs/architecture boundaries table | design & ownership |
| 2 | Storefront | landing (3D hero), search "watch", filters, product page, add to bag | A1 discovery |
| 3 | **Capstone race** | Browser A (customer@) and B (new account): both add **Limited Edition (1 of 1)** → click *Place order* at the same moment → one order, the other sees "just sold out" | A7 concurrency |
| 4 | Checkout & pay | coupon WELCOME10, server totals, reservation countdown, *Pay with test card* (sandbox badge) | A2/A8 |
| 5 | **Duplicate webhook** | terminal: `node tests/incidents/drills.mjs` (drills 3 & 6) or Postman "Payment provider webhook" twice → `duplicate:true`, still one order/one refund | capstone idempotency |
| 6 | Warehouse | `/warehouse` command centre → Fulfilment → *Pack & create label* → *Mark delivered* | fulfilment, partial shipments |
| 7 | Returns + AI agent | customer order page → *Let the assistant handle it* → proposal → *Confirm return* → support `/support/returns` approve/receive → refund | A1/A2 AI ext, HITL |
| 8 | Four-eyes refund | support@ runs agent "refund MS-…" → `/support/ai` approve as same user (blocked) → support2@ approves | agentic safety |
| 9 | Assistant | ask "How long do I have to return an item?" → streaming, sources, thumbs-down + correction; ask an injection prompt → refusal | grounding, security |
| 10 | Seller | `/seller` analytics → create product (validation errors first) → feed import with `apps/ai-service/data/feeds/sample-feed-v1.csv` → row errors | A1/A5 |
| 11 | Admin | `/admin` KPIs & health → approve Kintsugi application → Operations: reconciliation, DLQ, toggle `ai.assistant` off (store still works) → Audit log | A4/A14/A15 |
| 12 | Quality | `npm test` summary, `pytest`, Playwright report, `ai-eval-report.md`, incident drill table, Swagger `/api/docs` | A11–A13, A15 |
| 13 | Limitations (30 s) | docs/known-limitations.md: sandbox adapters, not deployed, mock LLM | honesty |

Small change on request (practice): add a new order-state guard, a coupon rule, or a new eval case, then show the test going red then green.
