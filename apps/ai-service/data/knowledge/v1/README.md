# Knowledge dataset v1 (synthetic)

Provenance: written for MarketSphere by the project team; no third-party or customer data. Versioned by folder (`v1`).
Front matter fields: `id` (stable source id), `title`, `scope` (PUBLIC | SELLER_ALL | SELLER + `tenant` | STAFF),
`source_url` (citation link), optional `revoked: true` and `retention_days`.

Deliberate test fixtures:
- `partner-notes-aurum.md` is tenant-scoped (only Aurum Atelier may retrieve it) and contains an **indirect prompt
  injection** sentence used by the security evals.
- `warranty-legacy.md` is **revoked** and must never be retrieved (tests deletion/revocation filtering).
- `staff-playbook.md` is STAFF-only (customers and sellers must not retrieve it).

Transformations (see `app/rag/pipeline.py`): front matter parsed → markdown stripped → whitespace normalised →
content hashed (dedupe / change detection) → chunked by paragraph (~90 words, 1-paragraph overlap) → embedded →
upserted. Limitations: English only; hash embeddings capture lexical similarity, not deep semantics.
