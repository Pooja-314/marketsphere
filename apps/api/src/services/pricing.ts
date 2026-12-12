/**
 * Checkout pricing rules (pricing-rules@1). The Python pricing engine implements the same rules for
 * quotes/bulk/feeds; both are verified against packages/shared/fixtures/pricing-cases.json so they cannot drift.
 * All arithmetic is integer minor units with explicit half-up rounding.
 */
export const PRICING_RULES = {
  version: 'pricing-rules@1',
  freeShippingThresholdMinor: 5000,
  flatShippingMinor: 599,
  taxBps: { US: 825, IN: 1800, GB: 2000, DEFAULT: 0 } as Record<string, number>
};

export interface PriceLine { sellerId: string; unitPriceMinor: number; quantity: number }
export interface CouponRule { type: 'PERCENT' | 'FIXED'; value: number; minSubtotalMinor: number; sellerId: string | null }

const halfUpDiv = (num: number, den: number) => Math.floor((num + den / 2) / den);

export function computeTotals(lines: PriceLine[], country: string, coupon?: CouponRule | null) {
  const lineTotals = lines.map((l) => l.unitPriceMinor * l.quantity);
  const subtotalMinor = lineTotals.reduce((a, b) => a + b, 0);
  const eligibleIdx = lines.map((l, i) => (!coupon || coupon.sellerId === null || coupon.sellerId === l.sellerId ? i : -1)).filter((i) => i >= 0);
  const eligible = eligibleIdx.reduce((a, i) => a + lineTotals[i], 0);

  let discountMinor = 0;
  if (coupon && eligible > 0 && subtotalMinor >= coupon.minSubtotalMinor) {
    discountMinor = coupon.type === 'PERCENT' ? halfUpDiv(eligible * coupon.value, 100) : Math.min(coupon.value, eligible);
  }
  // Largest-remainder allocation so line discounts always sum exactly to the order discount.
  const lineDiscounts = lines.map(() => 0);
  if (discountMinor > 0) {
    const shares = eligibleIdx.map((i) => ({ i, exact: (discountMinor * lineTotals[i]) / eligible }));
    let allocated = 0;
    for (const s of shares) { lineDiscounts[s.i] = Math.floor(s.exact); allocated += lineDiscounts[s.i]; }
    shares.sort((a, b) => (b.exact - Math.floor(b.exact)) - (a.exact - Math.floor(a.exact)) || a.i - b.i);
    for (let k = 0; allocated < discountMinor; k++, allocated++) lineDiscounts[shares[k % shares.length].i]++;
  }
  const taxable = subtotalMinor - discountMinor;
  const shippingMinor = subtotalMinor === 0 || taxable >= PRICING_RULES.freeShippingThresholdMinor ? 0 : PRICING_RULES.flatShippingMinor;
  const bps = PRICING_RULES.taxBps[country.toUpperCase()] ?? PRICING_RULES.taxBps.DEFAULT;
  const taxMinor = halfUpDiv(taxable * bps, 10_000);
  return { subtotalMinor, discountMinor, shippingMinor, taxMinor, totalMinor: taxable + shippingMinor + taxMinor, lineDiscounts };
}

export function commission(grossMinor: number, bps: number) {
  const commissionMinor = halfUpDiv(grossMinor * bps, 10_000);
  return { commissionMinor, netMinor: grossMinor - commissionMinor };
}
