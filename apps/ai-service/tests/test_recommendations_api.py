from app.llm.prompts import registry
from tests.conftest import IDS, TOKEN

SVC = {"Authorization": f"Bearer {TOKEN}"}


async def test_similar_products_are_explainable_and_exclude_inactive(client):
    r = await client.get("/v1/recommendations", params={"product_id": IDS["p0"], "limit": 4}, headers=SVC)
    d = r.json()
    assert d["strategy"] == "similar" and d["items"]
    ids = [i["id"] for i in d["items"]]
    assert IDS["p0"] not in ids and IDS["p5"] not in ids  # never itself, never blocked products
    assert d["items"][0]["id"] in {IDS["p1"], IDS["p2"]}  # same category / co-purchased
    ring = next(i for i in d["items"] if i["id"] == IDS["p1"])
    assert "also bought" in ring["explanation"] and ring["evidence"]["coPurchasers"] == 1
    assert "not probabilities" in d["note"]


async def test_personalised_recommendations_exclude_already_purchased(client):
    d = (await client.get("/v1/recommendations", params={"user_id": IDS["customer"]}, headers=SVC)).json()
    assert d["strategy"] == "personal"
    assert IDS["p2"] not in [i["id"] for i in d["items"]]
    assert all(i["explanation"].startswith("Because you showed interest in") for i in d["items"])


async def test_cold_start_falls_back_to_explained_popularity(client):
    d = (await client.get("/v1/recommendations", params={"user_id": IDS["admin"]}, headers=SVC)).json()
    assert d["strategy"] == "popularity" and d["fallback"] is True and "no personal history" in d["items"][0]["explanation"]
    cat = (await client.get("/v1/recommendations", params={"category": "kitchen"}, headers=SVC)).json()
    assert cat["strategy"] == "category" and {i["category"] for i in cat["items"]} == {"kitchen"}


async def test_recommendation_input_validation(client):
    assert (await client.get("/v1/recommendations", params={"product_id": "1 OR 1=1"}, headers=SVC)).status_code == 422
    assert (await client.get("/v1/recommendations", params={"limit": 500}, headers=SVC)).status_code == 422
    assert (await client.get("/v1/recommendations")).status_code == 401


async def test_reindex_is_idempotent(client):
    r = await client.post(f"/v1/index/products/{IDS['p0']}", headers=SVC)
    assert r.json() == {"productId": IDS["p0"], "indexed": False, "reason": "unchanged"}
    assert (await client.post(f"/v1/index/products/{IDS['p5']}", headers=SVC)).json()["indexed"] is False


async def test_health_metrics_schemas_and_prompt_registry(client):
    assert (await client.get("/health/live")).json() == {"status": "ok"}
    ready = await client.get("/health/ready")
    assert ready.status_code == 200 and ready.json()["checks"]["database"]["ok"]
    assert "ai_http_request_duration_seconds" in (await client.get("/metrics")).text
    schemas = (await client.get("/v1/tools/schemas", headers=SVC)).json()["tools"]
    refund = next(t for t in schemas if t["name"] == "issue_return_refund")
    assert refund["kind"] == "write" and refund["requiresApproval"] and refund["riskLevel"] == "FINANCIAL" and "CUSTOMER" not in refund["allowedRoles"]
    r = await client.get("/health/live", headers={"X-Request-Id": "trace-xyz-123"})
    assert r.headers["x-request-id"] == "trace-xyz-123"
    reg = registry()
    assert {"support-assistant@v1", "support-assistant@v2", "return-agent@v1"} <= set(reg)
    assert all(p.owner.startswith("@") for p in reg.values())
