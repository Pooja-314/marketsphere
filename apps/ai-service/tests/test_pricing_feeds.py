import json
import pathlib

import pytest

from app.feeds.parser import FeedError, parse_price, process_feed
from app.pricing.engine import Coupon, Line, Promotion, apply_promotions, commission, compute_totals
from tests.conftest import ROOT, TOKEN

FIXTURE = json.loads((ROOT / "packages/shared/fixtures/pricing-cases.json").read_text())
SVC = {"Authorization": f"Bearer {TOKEN}"}


@pytest.mark.parametrize("case", FIXTURE["cases"], ids=lambda c: c["name"])
def test_pricing_matches_shared_fixture(case):
    i = case["input"]
    lines = [Line(x["sellerId"], x["unitPriceMinor"], x["quantity"]) for x in i["lines"]]
    c = i.get("coupon")
    coupon = Coupon(c["type"], c["value"], c["minSubtotalMinor"], c["sellerId"]) if c else None
    assert compute_totals(lines, i["country"], coupon) == case["expected"]


def test_commission_rounding_and_bounds():
    for c in FIXTURE["commissionCases"]:
        assert commission(c["grossMinor"], c["bps"]) == {"commissionMinor": c["commissionMinor"], "netMinor": c["netMinor"]}
    with pytest.raises(ValueError):
        commission(100, 9000)


def test_best_single_promotion_per_line():
    lines = [Line("s1", 10000, 1, category="kitchen"), Line("s2", 2000, 2, category="fashion")]
    promos = [Promotion("Kitchen 10%", "CATEGORY", "kitchen", "PERCENT", 10), Promotion("Seller s1 £15", "SELLER", "s1", "FIXED", 1500)]
    out = apply_promotions(lines, promos)
    assert out[0]["promotion"] == "Seller s1 £15" and out[0]["promotionMinor"] == 1500
    assert out[1]["promotionMinor"] == 0 and out[1]["netMinor"] == 4000


async def test_quote_endpoint_validates_and_requires_service_token(client):
    body = {"country": "US", "lines": [{"sellerId": "s1", "unitPriceMinor": 1999, "quantity": 2}]}
    assert (await client.post("/v1/pricing/quote", json=body)).status_code == 401
    r = await client.post("/v1/pricing/quote", json=body, headers=SVC)
    assert r.status_code == 200 and r.json()["totalMinor"] == 4927 and r.json()["rulesVersion"] == "pricing-rules@1"
    bad = await client.post("/v1/pricing/quote", json={**body, "lines": [{"sellerId": "s1", "unitPriceMinor": -5, "quantity": 1}]}, headers=SVC)
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "VALIDATION_FAILED"
    r = await client.post("/v1/pricing/commissions", json={"items": [{"grossMinor": 10000, "bps": 1000}, {"grossMinor": 999, "bps": 1250}]}, headers=SVC)
    assert r.json()["totals"] == {"grossMinor": 10999, "commissionMinor": 1125, "netMinor": 9874}


SAMPLE = (pathlib.Path(__file__).resolve().parents[1] / "data/feeds/sample-feed-v1.csv").read_bytes()


def test_sample_feed_normalises_dedupes_and_reports_errors_deterministically():
    r = process_feed(SAMPLE, "sample.csv")
    assert r == process_feed(SAMPLE, "sample.csv")  # deterministic
    assert (r["totalRows"], r["validRows"], r["invalidRows"]) == (7, 3, 4)
    lamp = next(p for p in r["products"] if p["title"] == "Atelier Desk Lamp")
    assert [v["sku"] for v in lamp["variants"]] == ["LMN-LAMP-BR", "LMN-LAMP-BK"]
    assert lamp["variants"][0] == {"sku": "LMN-LAMP-BR", "name": "Brass", "priceMinor": 12900, "attributes": {"finish": "brass", "bulb": "E27"}, "compareAtMinor": 14900}
    sconce = next(p for p in r["products"] if p["title"] == "Wall Sconce")
    assert sconce["variants"][0]["priceMinor"] == 104950 and sconce["categorySlug"] == "home-living"
    msgs = {e["row"]: e["message"] for e in r["errors"]}
    assert "duplicate SKU" in msgs[5] and "unrecognised price" in msgs[6] and "unknown category" in msgs[7] and "USD" in msgs[8]


@pytest.mark.parametrize("raw,minor", [("$1,299.00", 129900), ("12.5", 1250), ("0.005", None), ("-3", None), ("1.299,00", None)])
def test_price_parsing(raw, minor):
    if minor is None:
        with pytest.raises(ValueError):
            parse_price(raw)
    else:
        assert parse_price(raw) == minor


@pytest.mark.parametrize("content,name,code", [(b"", "a.csv", "FEED_EMPTY"), (b"{bad json", "a.json", "FEED_MALFORMED"), (b"name,cost\nx,1", "a.csv", "FEED_MALFORMED"),
                                                (b"\xff\xfe\x00bad", "a.csv", "FEED_MALFORMED"), (b"[]", "a.json", "FEED_EMPTY")])
def test_malformed_feeds_are_rejected_with_codes(content, name, code):
    with pytest.raises(FeedError) as e:
        process_feed(content, name)
    assert e.value.code == code


def test_json_feed_and_https_only_images():
    feed = json.dumps({"products": [{"sku": "J-1", "title": "Json Item", "category": "kitchen", "price": 10, "image_url": "javascript:alert(1)"},
                                    {"sku": "J-2", "title": "Json Item 2", "category": "kitchen", "price": 10, "image_url": "https://cdn.example/x.png"}]}).encode()
    r = process_feed(feed, "f.json")
    assert r["validRows"] == 1 and r["errors"][0]["field"] == "image_url"


async def test_feed_endpoint(client):
    r = await client.post("/v1/feeds/validate", files={"file": ("sample.csv", SAMPLE, "text/csv")}, headers=SVC)
    assert r.status_code == 200 and r.json()["validRows"] == 3
    r = await client.post("/v1/feeds/validate", files={"file": ("e.csv", b"", "text/csv")}, headers=SVC)
    assert r.status_code == 422 and r.json()["error"]["code"] == "FEED_EMPTY"
