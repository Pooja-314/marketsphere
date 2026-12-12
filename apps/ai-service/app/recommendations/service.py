"""Explainable recommendations over synthetic browsing/purchase signals (product_events) and product embeddings.

Strategies (first applicable wins):
  similar      product_id given: cosine similarity (pgvector) blended with co-purchase lift
  personal     customer with history: profile vector = weighted mean of viewed(1)/carted(2)/purchased(3) items
  category     category given: popularity within category
  popularity   cold start: purchases in the last 30 days, then rating — explicit 'no history' explanation
Every item carries an explanation and the evidence (signal + value). Scores are relative, not probabilities.
"""
import hashlib

from app.db import pool
from app.llm.embeddings import get_embedder, to_pgvector
from app.observability import metrics

ACTIVE = "p.status = 'ACTIVE' AND p.deleted_at IS NULL AND s.status = 'APPROVED'"
CARD = """p.id::text AS id, p.title, c.slug AS category, p.rating_avg::float AS rating_avg,
  (SELECT min(price_minor) FROM product_variants v WHERE v.product_id = p.id AND v.is_active) AS price_minor,
  (SELECT url FROM product_images WHERE product_id = p.id ORDER BY position LIMIT 1) AS image_url"""


async def index_product(product_id: str) -> dict:
    async with pool().connection() as c:
        r = await (await c.execute(f"""SELECT p.id, p.title, p.brand, p.description, c.name AS category, ({ACTIVE}) AS active,
              (SELECT string_agg(name, ' ') FROM product_variants WHERE product_id = p.id) AS variants
            FROM products p JOIN categories c ON c.id = p.category_id JOIN sellers s ON s.id = p.seller_id WHERE p.id = %s""", (product_id,))).fetchone()  # noqa: S608
        if not r or not r["active"]:
            await c.execute("DELETE FROM product_embeddings WHERE product_id = %s", (product_id,))
            return {"productId": product_id, "indexed": False, "reason": "inactive or missing"}
        text = f"{r['title']}. {r['category']}. {r['brand'] or ''}. {r['description']} {r['variants'] or ''}"
        h = hashlib.sha256(text.encode()).hexdigest()
        emb = get_embedder()
        cur = await (await c.execute("SELECT content_hash, embedding_model FROM product_embeddings WHERE product_id = %s", (product_id,))).fetchone()
        if cur and cur["content_hash"] == h and cur["embedding_model"] == emb.name:
            return {"productId": product_id, "indexed": False, "reason": "unchanged"}
        vec = to_pgvector((await emb.embed([text]))[0])
        await c.execute("""INSERT INTO product_embeddings(product_id, embedding, embedding_model, content_hash) VALUES (%s, %s::vector, %s, %s)
            ON CONFLICT (product_id) DO UPDATE SET embedding = EXCLUDED.embedding, embedding_model = EXCLUDED.embedding_model, content_hash = EXCLUDED.content_hash, updated_at = now()""",
                        (product_id, vec, emb.name, h))
    return {"productId": product_id, "indexed": True}


async def index_all() -> dict:
    async with pool().connection() as c:
        ids = [str(r["id"]) for r in await (await c.execute("SELECT id FROM products")).fetchall()]
    results = [await index_product(i) for i in ids]
    return {"total": len(ids), "indexed": sum(r["indexed"] for r in results)}


async def recommend(product_id: str | None = None, user_id: str | None = None, category: str | None = None, limit: int = 8) -> dict:
    async with pool().connection() as c:
        if product_id:
            anchor = await (await c.execute("SELECT p.title, c.name AS category, e.embedding FROM products p JOIN categories c ON c.id = p.category_id LEFT JOIN product_embeddings e ON e.product_id = p.id WHERE p.id = %s", (product_id,))).fetchone()
            if anchor and anchor["embedding"] is not None:
                rows = await (await c.execute(f"""
                    WITH co AS (SELECT b.product_id, count(DISTINCT b.user_id)::float AS n FROM product_events a JOIN product_events b
                                  ON a.user_id = b.user_id AND b.product_id <> a.product_id AND b.event_type = 'PURCHASE'
                                WHERE a.product_id = %(pid)s AND a.event_type = 'PURCHASE' GROUP BY b.product_id),
                         mx AS (SELECT GREATEST(max(n), 1) AS m FROM co)
                    SELECT {CARD}, cc.name AS category_name, 1 - (e.embedding <=> %(emb)s::vector) AS sim, COALESCE(co.n, 0) AS co_buyers,
                           0.7 * (1 - (e.embedding <=> %(emb)s::vector)) + 0.3 * COALESCE(co.n, 0) / (SELECT m FROM mx) AS score
                    FROM product_embeddings e JOIN products p ON p.id = e.product_id JOIN sellers s ON s.id = p.seller_id
                    JOIN categories c ON c.id = p.category_id JOIN categories cc ON cc.id = p.category_id LEFT JOIN co ON co.product_id = p.id
                    WHERE p.id <> %(pid)s AND {ACTIVE} ORDER BY score DESC, p.id LIMIT %(lim)s""",  # noqa: S608
                    {"pid": product_id, "emb": anchor["embedding"], "lim": limit})).fetchall()
                items = [{**_card(r), "score": round(r["score"], 4), "explanation": (f"Customers who bought {anchor['title']} also bought this" if r["co_buyers"] >= 1
                          else f"Similar to {anchor['title']}" + (f" (also in {r['category_name']})" if r["category_name"] == anchor["category"] else "")),
                          "evidence": {"cosineSimilarity": round(r["sim"], 3), "coPurchasers": int(r["co_buyers"])}} for r in rows]
                return _done("similar", items, confidence=_conf(items))
        if user_id:
            hist = await (await c.execute(f"""SELECT e.product_id, p.title, max(CASE e.event_type WHEN 'PURCHASE' THEN 3 WHEN 'CART' THEN 2 ELSE 1 END) AS w,
                    bool_or(e.event_type = 'PURCHASE') AS bought
                FROM product_events e JOIN products p ON p.id = e.product_id JOIN sellers s ON s.id = p.seller_id
                WHERE e.user_id = %s AND e.created_at > now() - interval '90 days' AND {ACTIVE} GROUP BY e.product_id, p.title ORDER BY w DESC LIMIT 25""", (user_id,))).fetchall()  # noqa: S608
            if hist:
                rows = await (await c.execute(f"""
                    WITH h AS (SELECT * FROM unnest(%(ids)s::uuid[], %(w)s::float[]) AS t(product_id, w)),
                         prof AS (SELECT avg(e.embedding) AS v FROM h JOIN product_embeddings e ON e.product_id = h.product_id CROSS JOIN LATERAL generate_series(1, h.w::int))
                    SELECT {CARD}, 1 - (e.embedding <=> (SELECT v FROM prof)) AS score,
                           (SELECT p2.title FROM h JOIN products p2 ON p2.id = h.product_id JOIN product_embeddings e2 ON e2.product_id = h.product_id
                            ORDER BY e2.embedding <=> e.embedding LIMIT 1) AS because
                    FROM product_embeddings e JOIN products p ON p.id = e.product_id JOIN sellers s ON s.id = p.seller_id JOIN categories c ON c.id = p.category_id
                    WHERE {ACTIVE} AND NOT (p.id = ANY(%(bought)s::uuid[])) AND (SELECT v FROM prof) IS NOT NULL
                    ORDER BY score DESC, p.id LIMIT %(lim)s""",  # noqa: S608
                    {"ids": [r["product_id"] for r in hist], "w": [float(r["w"]) for r in hist], "bought": [r["product_id"] for r in hist if r["bought"]], "lim": limit})).fetchall()
                if rows:
                    items = [{**_card(r), "score": round(r["score"], 4), "explanation": f"Because you showed interest in {r['because']}", "evidence": {"historyItems": len(hist), "profileSimilarity": round(r["score"], 3)}} for r in rows]
                    return _done("personal", items, confidence=_conf(items))
        rows = await (await c.execute(f"""SELECT {CARD}, (SELECT count(*) FROM product_events pe WHERE pe.product_id = p.id AND pe.event_type = 'PURCHASE'
                AND pe.created_at > now() - interval '30 days')::int AS purchases
            FROM products p JOIN sellers s ON s.id = p.seller_id JOIN categories c ON c.id = p.category_id
            WHERE {ACTIVE} AND (%(cat)s::text IS NULL OR c.slug = %(cat)s) AND (%(pid)s::uuid IS NULL OR p.id <> %(pid)s::uuid)
            ORDER BY purchases DESC, p.rating_avg DESC, p.id LIMIT %(lim)s""", {"cat": category, "pid": product_id, "lim": limit})).fetchall()  # noqa: S608
    strategy = "category" if category else "popularity"
    items = [{**_card(r), "score": float(r["purchases"]), "explanation": (f"Popular in this category: {r['purchases']} purchases in 30 days" if category
              else f"Trending now — {r['purchases']} purchases in the last 30 days (no personal history yet)"), "evidence": {"purchases30d": r["purchases"]}} for r in rows]
    return _done(strategy, items, confidence=0.3, fallback=True)


def _card(r: dict) -> dict:
    return {k: r[k] for k in ("id", "title", "category", "rating_avg", "price_minor", "image_url")}


def _conf(items: list[dict]) -> float:
    return round(min(0.95, max(i["score"] for i in items)), 2) if items else 0.0


def _done(strategy: str, items: list[dict], confidence: float, fallback: bool = False) -> dict:
    metrics.inc("ai_recommendations_total", strategy=strategy)
    return {"strategy": strategy, "fallback": fallback, "confidence": confidence, "items": items,
            "note": "Scores are relative ranking signals, not probabilities."}
