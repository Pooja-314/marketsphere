# Known limitations (honest status)

## Not done / not verifiable in the build environment
| Item | Status | What to do |
|---|---|---|
| **Live deployment / public URL** | Not deployed: no cloud, DNS or registry credentials. **No URL is claimed.** | Follow [deployment/README.md](deployment/README.md#remaining-manual-steps-to-go-live) |
| **Docker images** | Dockerfiles and Compose are written, `docker compose config` validates both files, and the **exact container commands were run natively in production mode** (migrate → seed → API ready → worker → Next standalone). Images were **not built here** because Docker Hub was blocked by the environment's network policy. | `docker compose up -d --build` on your machine; CI job `docker-build` builds all four images |
| **GitHub Actions runs** | Workflows are written and lint-clean (`actionlint`), but have not run yet: the repository has not been pushed to GitHub. Every command they run was executed locally with passing results. | Push the repo; check the Actions tab |
| **Pull-request reviews** | History uses feature branches merged with `--no-ff` ("Merge pull request #n…") to mirror a PR workflow, but these were local merges, not GitHub PRs with human reviewers. | Use the PR template + CODEOWNERS + `protect-main.sh` going forward |
| **Demo recording / screenshots** | Screenshots are generated automatically (Playwright). A narrated video must be recorded by the learner. | [demo-checklist.md](demo-checklist.md) |

## Mocks and sandboxes (by design; never presented as real)
- **Payments**: sandbox provider (deterministic ids, signed events). No Stripe/Razorpay integration; the `PaymentProvider` interface is where it would plug in.
- **Shipping**: sandbox carrier with deterministic tracking numbers; no carrier APIs.
- **Email**: console provider (masked recipient in logs); no SMTP/SES adapter yet.
- **Object storage**: local disk; no S3 adapter yet. Seller documents are stored and size/type-checked, but not virus-scanned or KYC-verified.
- **LLM**: deterministic mock by default. The OpenAI-compatible provider is implemented (streaming, retries, circuit breaker) but was exercised only through mocks/unit paths, because no API key was available. Evaluation scores reflect the mock.
- **Embeddings**: local hash embeddings (lexical similarity). OpenAI embeddings are supported via configuration.

## Engineering trade-offs
- **Prisma replaced by `pg` + SQL migrations** (engine binaries blocked; justification in ADR-001). No generated DB client types: rows are typed at service boundaries, and ESLint reports remaining `any` usages as warnings.
- **Pricing rules exist in TS (checkout) and Python (bulk/promotions)**: kept in lock-step by a shared fixture tested on both sides, not by a single runtime.
- **Single currency (USD) and a simple tax table** (US/IN/GB by flat rate). Real tax engines (VAT/GST by category/region) are out of scope.
- **One warehouse per order line**: a line is reserved from the warehouse with the most availability. Splitting one line across warehouses is not supported (multi-line orders can span warehouses and ship partially).
- **Promotions engine**: automatic promotions are implemented in the Python pricing API (`/v1/pricing/quote`) but are not yet applied in the Express checkout (coupons are).
- **Rate limiting** is fixed-window; nginx adds a token-bucket layer in production.
- **Access-token revocation** uses Redis plus an in-process denylist; in a multi-replica deployment during a Redis outage, a revoked token stays valid on other replicas until it expires (≤ 15 min).
- **AI retention purge job** (transcripts 90 days) is documented but not implemented.
- **Accessibility**: semantic HTML, labels, focus rings, keyboard navigation, `aria-live` and reduced-motion support are implemented, but no formal WCAG audit (axe/Lighthouse report) was run.
- **Load figures** come from a 2-vCPU sandbox and are indicative only.
