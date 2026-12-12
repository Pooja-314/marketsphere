import base64
import hashlib
import hmac
import json
import os
import pathlib
import time
import uuid

os.environ.update({
    "DATABASE_URL": os.environ.get("AI_TEST_DATABASE_URL", "postgres://postgres:postgres@localhost:5432/marketsphere_ai_test"),
    "AI_SERVICE_TOKEN": "svc-test-token-0123456789", "LLM_PROVIDER": "mock", "EMBEDDING_PROVIDER": "hash",
    "API_INTERNAL_URL": "http://express.test/api/v1", "AI_RATE_LIMIT_PER_MINUTE": "1000",
})

import httpx  # noqa: E402
import psycopg  # noqa: E402
import pytest  # noqa: E402

from app.db import close_pool, open_pool  # noqa: E402
from app.main import app  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parents[3]
DB = os.environ["DATABASE_URL"]
TOKEN = os.environ["AI_SERVICE_TOKEN"]
IDS = {k: str(uuid.uuid5(uuid.NAMESPACE_URL, f"marketsphere-test:{k}")) for k in ["customer", "customer2", "support", "support2", "admin", "seller_user", "seller2_user", "aurum", "other_seller", "cat_acc", "cat_kit"]}


def _create_db():
    base = DB.rsplit("/", 1)[0] + "/postgres"
    name = DB.rsplit("/", 1)[1]
    with psycopg.connect(base.replace("postgres://", "postgresql://"), autocommit=True) as c:
        c.execute(f"DROP DATABASE IF EXISTS {name} WITH (FORCE)")
        c.execute(f"CREATE DATABASE {name}")
    with psycopg.connect(DB.replace("postgres://", "postgresql://"), autocommit=True) as c:
        for f in sorted((ROOT / "apps/api/db/migrations").glob("*.sql")):
            c.execute(f.read_text())
        for r in ["CUSTOMER", "SELLER", "WAREHOUSE", "SUPPORT", "ADMIN"]:
            c.execute("INSERT INTO roles VALUES (%s,%s)", (r, r))
        users = [("customer", "CUSTOMER"), ("customer2", "CUSTOMER"), ("support", "SUPPORT"), ("support2", "SUPPORT"), ("admin", "ADMIN"), ("seller_user", "SELLER"), ("seller2_user", "SELLER")]
        for k, role in users:
            c.execute("INSERT INTO users(id, email, password_hash, full_name, role) VALUES (%s,%s,'x',%s,%s)", (IDS[k], f"{k}@t.dev", k.title(), role))
        c.execute("INSERT INTO sellers(id, user_id, business_name, slug) VALUES (%s,%s,'Aurum Atelier','aurum-atelier'), (%s,%s,'Other Shop','other-shop')",
                  (IDS["aurum"], IDS["seller_user"], IDS["other_seller"], IDS["seller2_user"]))
        c.execute("INSERT INTO categories(id, slug, name) VALUES (%s,'accessories','Watches & Accessories'), (%s,'kitchen','Kitchen & Dining')", (IDS["cat_acc"], IDS["cat_kit"]))
        prods = [("Emerald Chronograph Watch", "accessories", "Steel watch with emerald dial and sapphire crystal", 34900, "aurum"),
                 ("Gold Signet Ring", "accessories", "Gold vermeil ring with engravable face", 12900, "aurum"),
                 ("Titanium Dive Watch", "accessories", "Automatic dive watch with ceramic bezel and steel bracelet", 45900, "other_seller"),
                 ("Cast Iron Dutch Oven", "kitchen", "Enamelled cast iron pot for braises and bread", 21900, "other_seller"),
                 ("Olive Wood Serving Board", "kitchen", "Olive wood board for cheese and bread", 5900, "other_seller"),
                 ("Blocked Replica Watch", "accessories", "replica watch", 999, "other_seller")]
        for i, (t, cat, d, price, s) in enumerate(prods):
            pid = str(uuid.UUID(int=i + 1))
            IDS[f"p{i}"] = pid
            c.execute("INSERT INTO products(id, seller_id, category_id, title, slug, description, status) VALUES (%s,%s,%s,%s,%s,%s,%s)",
                      (pid, IDS[s], IDS["cat_acc" if cat == "accessories" else "cat_kit"], t, f"p{i}", d, "BLOCKED" if "Blocked" in t else "ACTIVE"))
            c.execute("INSERT INTO product_variants(product_id, sku, name, price_minor) VALUES (%s,%s,'Default',%s)", (pid, f"SKU-{i:04d}", price))
        # synthetic signals: customer2 bought watch + ring (co-purchase); customer viewed the dutch oven and the dive watch
        for u, p, e in [("customer2", "p0", "PURCHASE"), ("customer2", "p1", "PURCHASE"), ("customer", "p3", "VIEW"), ("customer", "p2", "PURCHASE")]:
            c.execute("INSERT INTO product_events(user_id, product_id, event_type) VALUES (%s,%s,%s)", (IDS[u], IDS[p], e))


@pytest.fixture(scope="session", autouse=True)
async def database():
    _create_db()
    await open_pool(DB)
    from app.rag.pipeline import run
    from app.recommendations.service import index_all
    report = await run(include_products=True, checkpoint=None)
    assert not report.failed, report.failed
    await index_all()
    yield
    await close_pool()


def headers(role: str = "CUSTOMER", user: str | None = "customer", seller: str | None = None, token: str | None = None, sig_ok: bool = True) -> dict:
    ctx = base64.urlsafe_b64encode(json.dumps({"id": IDS.get(user) if user else None, "role": role, "sellerId": IDS.get(seller) if seller else None,
                                               "ts": time.time() * 1000}).encode()).decode().rstrip("=")
    sig = hmac.new(TOKEN.encode(), ctx.encode(), hashlib.sha256).hexdigest() if sig_ok else "0" * 64
    h = {"Authorization": f"Bearer {TOKEN}", "X-User-Context": ctx, "X-Context-Signature": sig, "X-Request-Id": f"test-{uuid.uuid4().hex[:8]}"}
    if token or user:
        h["X-User-Token"] = token or f"tok-{user}"
    return h


@pytest.fixture
async def client():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ai.test") as c:
        yield c


def parse_sse(text: str) -> list[tuple[str, object]]:
    out = []
    for block in text.strip().split("\n\n"):
        lines = dict(line.split(": ", 1) for line in block.split("\n") if ": " in line)
        if "event" in lines:
            out.append((lines["event"], json.loads(lines["data"])))
    return out
