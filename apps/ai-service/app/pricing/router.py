from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.pricing.engine import RULES_VERSION, Coupon, Line, Promotion, apply_promotions, commission, compute_totals
from app.security import require_service

router = APIRouter(prefix="/v1/pricing", tags=["pricing"], dependencies=[Depends(require_service)])


class LineIn(BaseModel):
    sellerId: str = Field(min_length=1, max_length=64)
    unitPriceMinor: int = Field(gt=0, le=100_000_000)
    quantity: int = Field(gt=0, le=1000)
    category: str | None = None
    productId: str | None = None


class CouponIn(BaseModel):
    type: Literal["PERCENT", "FIXED"]
    value: int = Field(gt=0)
    minSubtotalMinor: int = Field(0, ge=0)
    sellerId: str | None = None


class PromotionIn(BaseModel):
    name: str
    scope: Literal["CATEGORY", "SELLER", "PRODUCT"]
    scopeId: str
    type: Literal["PERCENT", "FIXED"]
    value: int = Field(gt=0)


class QuoteIn(BaseModel):
    country: str = Field(min_length=2, max_length=2)
    lines: list[LineIn] = Field(min_length=1, max_length=200)
    coupon: CouponIn | None = None
    promotions: list[PromotionIn] = Field(default_factory=list, max_length=100)


@router.post("/quote")
def quote(body: QuoteIn) -> dict:
    lines = [Line(ln.sellerId, ln.unitPriceMinor, ln.quantity, ln.category, ln.productId) for ln in body.lines]
    promos = [Promotion(p.name, p.scope, p.scopeId, p.type, p.value) for p in body.promotions]
    promoted = apply_promotions(lines, promos)
    # Promotions reduce the effective unit price before coupon/tax computation.
    effective = [Line(ln.seller_id, max(1, p["netMinor"] // ln.quantity), ln.quantity, ln.category, ln.product_id) for ln, p in zip(lines, promoted, strict=True)]
    c = body.coupon
    totals = compute_totals(effective, body.country, Coupon(c.type, c.value, c.minSubtotalMinor, c.sellerId) if c else None)
    return {"rulesVersion": RULES_VERSION, "promotions": promoted, **totals}


class CommissionIn(BaseModel):
    items: list[dict] = Field(min_length=1, max_length=10_000)


@router.post("/commissions")
def commissions(body: CommissionIn) -> dict:
    rows, totals = [], {"grossMinor": 0, "commissionMinor": 0, "netMinor": 0}
    for it in body.items:
        r = commission(int(it["grossMinor"]), int(it["bps"]))
        rows.append({**it, **r})
        totals["grossMinor"] += int(it["grossMinor"])
        totals["commissionMinor"] += r["commissionMinor"]
        totals["netMinor"] += r["netMinor"]
    return {"rulesVersion": RULES_VERSION, "items": rows, "totals": totals}
