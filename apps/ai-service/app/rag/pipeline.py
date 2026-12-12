"""Reproducible knowledge pipeline: ingest -> validate -> normalize -> dedupe -> chunk -> embed -> upsert.

Idempotent & resumable:
- content_hash per document: unchanged docs are skipped; changed docs are re-chunked/re-embedded (re-index).
- a checkpoint file records documents finished in the current run, so a crashed run resumes where it stopped.
- per-document failures are reported and do not abort the batch; provider throttling is retried with backoff.
- documents whose source disappeared, or that are revoked/blocked, are excluded (revoked_at / deleted_at).
Run: python -m app.rag.pipeline [--products] [--reset-checkpoint]
"""
import argparse
import asyncio
import hashlib
import json
import re
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path

import yaml

from app.config import get_settings
from app.db import open_pool, pool
from app.llm.embeddings import ProviderThrottled, get_embedder, to_pgvector
from app.observability import log, metrics

KNOWLEDGE_DIR = Path(__file__).resolve().parents[2] / "data" / "knowledge" / "v1"
CHECKPOINT = Path(__file__).resolve().parents[2] / "data" / ".ingest-checkpoint.json"
SCOPES = {"PUBLIC", "SELLER_ALL", "SELLER", "STAFF"}
SOURCE_TYPES = {"policy": "POLICY", "faq": "FAQ", "guide": "SELLER_GUIDE", "staff": "POLICY", "tenant": "SELLER_GUIDE"}


@dataclass
class SourceDoc:
    source_type: str
    source_id: str
    title: str
    scope: str
    body: str
    source_url: str | None = None
    tenant_slug: str | None = None
    revoked: bool = False
    retention_days: int | None = None


@dataclass
class Report:
    run_id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    processed: int = 0
    skipped_unchanged: int = 0
    reindexed: int = 0
    revoked: int = 0
    chunks: int = 0
    failed: list[dict] = field(default_factory=list)
    resumed_from_checkpoint: int = 0
    seconds: float = 0.0


def normalize(md: str) -> str:
    md = re.sub(r"```.*?```", " ", md, flags=re.S)
    md = re.sub(r"^#{1,6}\s*", "", md, flags=re.M)
    md = re.sub(r"[*_`>]", "", md)
    md = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", md)
    md = re.sub(r"[ \t]+", " ", md)
    return re.sub(r"\n{3,}", "\n\n", md).strip()


def chunk(text: str, target_words: int = 90) -> list[str]:
    paras = [p.strip() for p in text.split("\n\n") if p.strip()]
    chunks, cur = [], []
    for p in paras:
        if cur and sum(len(x.split()) for x in cur) + len(p.split()) > target_words:
            chunks.append("\n\n".join(cur))
            cur = [cur[-1]] if len(cur[-1].split()) < target_words // 2 else []  # 1-paragraph overlap for context
        cur.append(p)
    if cur:
        chunks.append("\n\n".join(cur))
    return [c for c in chunks if c.strip()]


def load_markdown(path: Path) -> SourceDoc:
    raw = path.read_text(encoding="utf-8")
    m = re.match(r"^---\n(.*?)\n---\n(.*)$", raw, re.S)
    if not m:
        raise ValueError("missing front matter")
    meta = yaml.safe_load(m.group(1)) or {}
    for k in ("id", "title", "scope"):
        if not meta.get(k):
            raise ValueError(f"front matter missing '{k}'")
    if meta["scope"] not in SCOPES:
        raise ValueError(f"invalid scope {meta['scope']}")
    if meta["scope"] == "SELLER" and not meta.get("tenant"):
        raise ValueError("SELLER scope requires 'tenant'")
    body = normalize(m.group(2))
    if len(body) < 20:
        raise ValueError("document body is empty")
    prefix = meta["id"].split("-")[0]
    return SourceDoc(SOURCE_TYPES.get(prefix, "FAQ"), meta["id"], meta["title"], meta["scope"], body, meta.get("source_url"),
                     meta.get("tenant"), bool(meta.get("revoked")), meta.get("retention_days"))


async def product_docs() -> list[SourceDoc]:
    async with pool().connection() as c:
        rows = await (await c.execute("""SELECT p.id, p.title, p.brand, p.description, p.status, p.deleted_at, c.name AS category,
              (SELECT string_agg(v.name || ' ' || v.sku, ', ') FROM product_variants v WHERE v.product_id = p.id) AS variants
            FROM products p JOIN categories c ON c.id = p.category_id""")).fetchall()
    return [SourceDoc("PRODUCT", str(r["id"]), r["title"], "PUBLIC",
                      f"{r['title']} by {r['brand'] or 'unknown brand'} in {r['category']}. {r['description']} Variants: {r['variants'] or 'n/a'}.",
                      f"/products/{r['id']}", revoked=r["status"] != "ACTIVE" or r["deleted_at"] is not None) for r in rows]


async def embed_with_retry(embedder, texts: list[str], attempts: int = 5) -> list[list[float]]:
    for i in range(attempts):
        try:
            return await embedder.embed(texts)
        except ProviderThrottled:
            metrics.inc("ai_embedding_throttled_total")
            if i == attempts - 1:
                raise
            await asyncio.sleep(min(10, 0.5 * 2 ** i))
    return []


async def upsert_doc(doc: SourceDoc, embedder, report: Report) -> None:
    content_hash = hashlib.sha256(f"{doc.title}\n{doc.body}\n{doc.scope}\n{doc.tenant_slug}".encode()).hexdigest()
    async with pool().connection() as c, c.transaction():
        tenant_id = None
        if doc.tenant_slug:
            row = await (await c.execute("SELECT id FROM sellers WHERE slug = %s", (doc.tenant_slug,))).fetchone()
            if not row:
                raise ValueError(f"unknown tenant '{doc.tenant_slug}'")
            tenant_id = row["id"]
        existing = await (await c.execute("SELECT id, content_hash, embedding_version, revoked_at FROM documents WHERE source_type = %s AND source_id = %s FOR UPDATE",
                                          (doc.source_type, doc.source_id))).fetchone()
        if doc.revoked:
            if existing and existing["revoked_at"] is None:
                await c.execute("UPDATE documents SET revoked_at = now(), updated_at = now() WHERE id = %s", (existing["id"],))
                report.revoked += 1
            elif not existing:
                await c.execute("""INSERT INTO documents(source_type, source_id, title, access_scope, tenant_seller_id, source_url, content_hash, embedding_version, revoked_at)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s, now())""", (doc.source_type, doc.source_id, doc.title, doc.scope, tenant_id, doc.source_url, content_hash, embedder.name))
                report.revoked += 1
            return
        if existing and existing["content_hash"] == content_hash and existing["embedding_version"] == embedder.name and existing["revoked_at"] is None:
            report.skipped_unchanged += 1
            return
        pieces = chunk(doc.body)
        vectors = await embed_with_retry(embedder, [f"{doc.title}. {p}" for p in pieces])
        retention = f"now() + interval '{int(doc.retention_days)} days'" if doc.retention_days else "NULL"
        if existing:
            await c.execute(f"""UPDATE documents SET title=%s, access_scope=%s, tenant_seller_id=%s, source_url=%s, content_hash=%s, embedding_version=%s,
                revoked_at=NULL, deleted_at=NULL, retention_until={retention}, updated_at=now() WHERE id=%s""",  # noqa: S608 (int-cast value)
                (doc.title, doc.scope, tenant_id, doc.source_url, content_hash, embedder.name, existing["id"]))
            await c.execute("DELETE FROM document_chunks WHERE document_id = %s", (existing["id"],))
            doc_id = existing["id"]
            report.reindexed += 1
        else:
            row = await (await c.execute(f"""INSERT INTO documents(source_type, source_id, title, access_scope, tenant_seller_id, source_url, content_hash, embedding_version, retention_until)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,{retention}) RETURNING id""",  # noqa: S608
                (doc.source_type, doc.source_id, doc.title, doc.scope, tenant_id, doc.source_url, content_hash, embedder.name))).fetchone()
            doc_id = row["id"]
        for i, (p, v) in enumerate(zip(pieces, vectors, strict=True)):
            await c.execute("INSERT INTO document_chunks(document_id, chunk_index, content, token_count, embedding, embedding_model) VALUES (%s,%s,%s,%s,%s::vector,%s)",
                            (doc_id, i, p, max(1, len(p) // 4), to_pgvector(v), embedder.name))
        report.chunks += len(pieces)
        report.processed += 1


async def run(include_products: bool = False, knowledge_dir: Path = KNOWLEDGE_DIR, checkpoint: Path | None = CHECKPOINT, embedder=None) -> Report:
    t0 = time.perf_counter()
    embedder = embedder or get_embedder()
    report = Report()
    state = json.loads(checkpoint.read_text()) if checkpoint and checkpoint.exists() else {"done": []}
    done = set(state.get("done", []))
    report.resumed_from_checkpoint = len(done)
    docs: list[SourceDoc] = []
    for f in sorted(knowledge_dir.glob("*.md")):
        if f.name.lower() == "readme.md":
            continue
        try:
            docs.append(load_markdown(f))
        except (ValueError, yaml.YAMLError, UnicodeDecodeError) as e:
            report.failed.append({"source": f.name, "error": str(e)})
    if include_products:
        docs += await product_docs()
    for d in docs:
        key = f"{d.source_type}:{d.source_id}"
        if key in done:
            continue
        try:
            await upsert_doc(d, embedder, report)
            done.add(key)
            if checkpoint:
                checkpoint.write_text(json.dumps({"done": sorted(done)}))
        except Exception as e:  # noqa: BLE001 — partial failure is reported, batch continues
            report.failed.append({"source": key, "error": str(e)[:200]})
            log("warning", "ingest failed for document", source=key, error=type(e).__name__)
    # Knowledge files that disappeared from the dataset are soft-deleted (never retrieved again).
    present = [d.source_id for d in docs if d.source_type != "PRODUCT"]
    async with pool().connection() as c:
        await c.execute("UPDATE documents SET deleted_at = now() WHERE source_type <> 'PRODUCT' AND deleted_at IS NULL AND NOT (source_id = ANY(%s))", (present,))
    if checkpoint and checkpoint.exists() and not report.failed:
        checkpoint.unlink()  # completed cleanly: next run starts fresh (hash dedupe keeps it cheap)
    report.seconds = round(time.perf_counter() - t0, 3)
    metrics.inc("ai_ingest_documents_total", report.processed, outcome="indexed")
    metrics.inc("ai_ingest_documents_total", len(report.failed), outcome="failed")
    log("info", "ingest finished", **{k: v for k, v in report.__dict__.items() if k != "failed"}, failed=len(report.failed))
    return report


async def _main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--products", action="store_true")
    ap.add_argument("--reset-checkpoint", action="store_true")
    a = ap.parse_args()
    if a.reset_checkpoint and CHECKPOINT.exists():
        CHECKPOINT.unlink()
    await open_pool(get_settings().database_url)
    r = await run(include_products=a.products)
    print(json.dumps(r.__dict__, indent=2, default=str))


if __name__ == "__main__":
    asyncio.run(_main())
