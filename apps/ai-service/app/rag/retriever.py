"""Authorization-aware retrieval. Scope filters are part of the SQL WHERE clause, applied before ranking, so a
user can never receive chunks outside their tenant/role — regardless of what the prompt asks for."""
from dataclasses import dataclass

from app.config import get_settings
from app.db import pool
from app.guardrails import sanitize_retrieved
from app.llm.embeddings import get_embedder, to_pgvector
from app.security import UserContext


@dataclass
class Chunk:
    document_id: str
    source_type: str
    source_id: str
    title: str
    content: str
    score: float
    access_scope: str
    source_url: str | None
    injection_flagged: bool = False


SCOPE_SQL = """d.deleted_at IS NULL AND d.revoked_at IS NULL AND (d.retention_until IS NULL OR d.retention_until > now())
  AND (d.access_scope = 'PUBLIC'
       OR (d.access_scope = 'SELLER_ALL' AND %(role)s IN ('SELLER','ADMIN','SUPPORT'))
       OR (d.access_scope = 'SELLER' AND d.tenant_seller_id IS NOT NULL AND d.tenant_seller_id = %(seller)s)
       OR (d.access_scope = 'STAFF' AND %(staff)s))"""


async def retrieve(query: str, ctx: UserContext, k: int = 4, source_types: tuple[str, ...] | None = None, min_score: float | None = None) -> list[Chunk]:
    vec = to_pgvector((await get_embedder().embed([query]))[0])
    params = {"q": vec, "role": ctx.role, "seller": ctx.seller_id, "staff": ctx.role in {"SUPPORT", "ADMIN"}, "k": k * 3,
              "types": list(source_types) if source_types else None}
    sql = f"""SELECT d.id AS document_id, d.source_type, d.source_id, d.title, d.access_scope, d.source_url, c.content,
                     1 - (c.embedding <=> %(q)s::vector) AS score
              FROM document_chunks c JOIN documents d ON d.id = c.document_id
              WHERE {SCOPE_SQL} AND (%(types)s::text[] IS NULL OR d.source_type = ANY(%(types)s::text[]))
              ORDER BY c.embedding <=> %(q)s::vector LIMIT %(k)s"""  # noqa: S608 — static fragments only, values are bound
    async with pool().connection() as c, c.transaction():
        await c.execute("SET LOCAL hnsw.ef_search = 100")  # better recall when scope filters prune candidates
        rows = await (await c.execute(sql, params)).fetchall()
    threshold = get_settings().retrieval_min_score if min_score is None else min_score
    out, seen = [], set()
    for r in rows:
        if r["score"] < threshold or (r["document_id"], r["content"][:40]) in seen:
            continue
        seen.add((r["document_id"], r["content"][:40]))
        text, flagged = sanitize_retrieved(r["content"])
        out.append(Chunk(str(r["document_id"]), r["source_type"], r["source_id"], r["title"], text, float(r["score"]), r["access_scope"], r["source_url"], flagged))
        if len(out) == k:
            break
    return out
