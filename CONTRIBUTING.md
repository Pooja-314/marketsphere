# Contributing

## Branches & commits
- `main` is protected (see `infra/scripts/protect-main.sh`): PR required, 1 approving review incl. CODEOWNERS, all CI checks green, conversations resolved, no force pushes.
- Branch names: `feat/<area>-<topic>`, `fix/<issue>`, `chore/…`, `docs/…`, `migration/<nnn>-<name>`.
- Conventional commits: `feat(api): …`, `fix(web): …`, `test: …`, `docs: …`. Explain **why** in the body.

## Pull requests
Use the PR template. Reviewers check: correctness and tests (success, invalid input, authorization, failure path); security (authz on every new route, no secrets, input validation); data integrity (transactions, locks, idempotency, constraints); API docs regenerated; UX states (loading/empty/error).

### Database migrations
New numbered file only. Never edit an applied migration: the migrator aborts on checksum mismatch. Include the forward-fix/rollback plan in the PR. Reviewed by a CODEOWNER for `apps/api/db/migrations/`.

### Prompt / agent / tool changes
Prompts, tool schemas, agent states and eval datasets are code:
1. Add a new prompt version file (`support-assistant@v3.yaml`) with `owner`, `rationale`, `changelog`, `status: approved` only after review.
2. Run `python -m app.evals.run`; attach before/after examples to the PR (template table).
3. Review for behaviour, security (injection, leakage), cost (tokens) and regression risk.
4. Rollout: set `PROMPT_VERSION`; rollback: set it back to the previous approved id (no code change).
Environment-specific model settings live in env vars, never in prompt files; secrets never go in the repo.

## Local checks before pushing
```bash
npm run lint && npm run typecheck && npm test
(cd apps/ai-service && ruff check app tests && pytest -q)
python infra/scripts/gen_api_docs.py && git diff --exit-code apps/api/openapi docs/api
```
