## What & why
<!-- Link the issue. One paragraph on the change and the reason. -->

## Type
- [ ] Feature  - [ ] Fix  - [ ] Refactor  - [ ] Docs  - [ ] Migration  - [ ] Prompt / agent / tool change

## Checklist
- [ ] Tests added/updated for the success path, invalid input, authorization and at least one failure path
- [ ] `npm test`, `pytest` and lint pass locally; CI is green
- [ ] No secrets, real personal data or credentials committed
- [ ] API change? `infra/scripts/gen_api_docs.py` re-run (OpenAPI + Postman updated)
- [ ] **Migration?** new numbered file only (never edit an applied one); reversible plan or forward-fix documented; reviewed by a DB owner
- [ ] **Money / stock / auth logic?** concurrency + idempotency considered; second reviewer from CODEOWNERS
- [ ] **Prompt / agent / tool change?** new version id (never edit an approved prompt in place); `python -m app.evals.run` passes; before/after examples below; rollback = previous id

## Prompt changes (if any)
| Case | Before | After |
|---|---|---|

## Screenshots / evidence
