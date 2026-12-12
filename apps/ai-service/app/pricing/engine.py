"""Deterministic pricing, promotion and commission engine (pricing-rules@1).

Integer minor units only; explicit half-up rounding (Python's round() is banker's rounding, so it is never used).
Verified against packages/shared/fixtures/pricing-cases.json — the same fixture the Express checkout is tested with.
"""
from dataclasses import dataclass
from typing import Literal

RULES_VERSION = "pricing-rules@1"
FREE_SHIPPING_THRESHOLD = 5000
FLAT_SHIPPING = 599
TAX_BPS: dict[str, int] = {"US": 825, "IN": 1800, "GB": 2000, "DEFAULT": 0}


def half_up_div(num: int, den: int) -> int:
    return (2 * num + den) // (2 * den)


@dataclass(frozen=True)
class Line:
    seller_id: str
    unit_price_minor: int
    quantity: int
    category: str | None = None
    product_id: str | None = None


@dataclass(frozen=True)
class Coupon:
    type: Literal["PERCENT", "FIXED"]
    value: int
    min_subtotal_minor: int = 0
    seller_id: str | None = None


@dataclass(frozen=True)
class Promotion:
    """Automatic discount rule (discounts table). Applied per line before coupons; best single promotion per line wins."""
    name: str
    scope: Literal["CATEGORY", "SELLER", "PRODUCT"]
    scope_id: str
    type: Literal["PERCENT", "FIXED"]
    value: int

    def amount_for(self, line: Line) -> int:
        target = {"CATEGORY": line.category, "SELLER": line.seller_id, "PRODUCT": line.product_id}[self.scope]
        if target != self.scope_id:
            return 0
        gross = line.unit_price_minor * line.quantity
        amt = half_up_div(gross * self.value, 100) if self.type == "PERCENT" else self.value * line.quantity
        return min(amt, gross)


def compute_totals(lines: list[Line], country: str, coupon: Coupon | None = None) -> dict:
    line_totals = [ln.unit_price_minor * ln.quantity for ln in lines]
    subtotal = sum(line_totals)
    eligible_idx = [i for i, ln in enumerate(lines) if coupon is None or coupon.seller_id is None or coupon.seller_id == ln.seller_id]
    eligible = sum(line_totals[i] for i in eligible_idx)
    discount = 0
    if coupon and eligible > 0 and subtotal >= coupon.min_subtotal_minor:
        discount = half_up_div(eligible * coupon.value, 100) if coupon.type == "PERCENT" else min(coupon.value, eligible)
    line_discounts = [0] * len(lines)
    if discount > 0:
        # Largest remainder; ties broken by line index -> identical to the TypeScript implementation.
        shares = [(i, discount * line_totals[i], eligible) for i in eligible_idx]
        allocated = 0
        for i, num, den in shares:
            line_discounts[i] = num // den
            allocated += line_discounts[i]
        order = sorted(shares, key=lambda s: (-(s[1] % s[2]) / s[2], s[0]))
        k = 0
        while allocated < discount:
            line_discounts[order[k % len(order)][0]] += 1
            allocated += 1
            k += 1
    taxable = subtotal - discount
    shipping = 0 if subtotal == 0 or taxable >= FREE_SHIPPING_THRESHOLD else FLAT_SHIPPING
    bps = TAX_BPS.get(country.upper(), TAX_BPS["DEFAULT"])
    tax = half_up_div(taxable * bps, 10_000)
    return {"subtotalMinor": subtotal, "discountMinor": discount, "shippingMinor": shipping, "taxMinor": tax,
            "totalMinor": taxable + shipping + tax, "lineDiscounts": line_discounts}


def apply_promotions(lines: list[Line], promotions: list[Promotion]) -> list[dict]:
    out = []
    for ln in lines:
        best = max(promotions, key=lambda p: (p.amount_for(ln), p.name), default=None)
        amt = best.amount_for(ln) if best else 0
        out.append({"unitPriceMinor": ln.unit_price_minor, "quantity": ln.quantity, "promotion": best.name if amt else None,
                    "promotionMinor": amt, "netMinor": ln.unit_price_minor * ln.quantity - amt})
    return out


def commission(gross_minor: int, bps: int) -> dict:
    if gross_minor < 0 or not 0 <= bps <= 5000:
        raise ValueError("gross must be >= 0 and bps within 0..5000")
    c = half_up_div(gross_minor * bps, 10_000)
    return {"commissionMinor": c, "netMinor": gross_minor - c}
