// Concurrency + latency under contention: N customers check out the same SKU (stock S) at the same instant.
// Asserts: exactly S succeed, N-S get 409 OUT_OF_STOCK, stock never negative. Usage: BASE=... DATABASE_URL=... node tests/performance/checkout-burst.mjs
import pg from 'pg';
const BASE = process.env.BASE ?? 'http://localhost:4000';
const N = Number(process.env.N ?? 100), S = Number(process.env.STOCK ?? 20);
const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
const v = (await db.query(`SELECT v.id, v.sku FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.status='ACTIVE' AND v.sku = 'NW-BTL-750'`)).rows[0];
const wh = (await db.query(`SELECT warehouse_id FROM inventory WHERE variant_id = $1 ORDER BY warehouse_id LIMIT 1`, [v.id])).rows[0].warehouse_id;
await db.query(`UPDATE inventory SET on_hand = CASE WHEN warehouse_id = $2 THEN reserved + $3 ELSE reserved END WHERE variant_id = $1`, [v.id, wh, S]); // exactly S sellable (perf fixture)
const login = async (i) => {
  const email = `burst-${Date.now()}-${i}@perf.test`;
  const r = await fetch(`${BASE}/api/v1/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'BurstTest2026x', fullName: 'Burst Buyer' }) });
  return (await r.json()).data.accessToken;
};
const tokens = await Promise.all(Array.from({ length: N }, (_, i) => login(i)));
await Promise.all(tokens.map((t) => fetch(`${BASE}/api/v1/cart/items`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` }, body: JSON.stringify({ variantId: v.id, quantity: 1 }) })));
const addr = { fullName: 'Burst Buyer', line1: '1 Load St', city: 'Perf', state: 'PF', postalCode: '10001', country: 'US' };
const t0 = performance.now();
const res = await Promise.all(tokens.map(async (t, i) => { const s = performance.now(); const r = await fetch(`${BASE}/api/v1/orders`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}`, 'Idempotency-Key': `burst-${i}-${Date.now()}` }, body: JSON.stringify({ shippingAddress: addr }) }); return { status: r.status, ms: performance.now() - s, code: r.ok ? null : (await r.json()).error?.code }; }));
const wall = performance.now() - t0;
const lat = res.map((r) => r.ms).sort((a, b) => a - b);
const stock = (await db.query(`SELECT sum(on_hand)::int on_hand, sum(reserved)::int reserved, bool_and(on_hand >= 0 AND reserved <= on_hand) ok FROM inventory WHERE variant_id = $1`, [v.id])).rows[0];
const summary = { customers: N, sellableUnits: S, created: res.filter((r) => r.status === 201).length, outOfStock: res.filter((r) => r.code === 'OUT_OF_STOCK').length,
  otherErrors: res.filter((r) => r.status !== 201 && r.code !== 'OUT_OF_STOCK').map((r) => r.code), wallMs: Math.round(wall), p50ms: Math.round(lat[Math.floor(N * 0.5)]), p95ms: Math.round(lat[Math.floor(N * 0.95)]), stock };
console.log(JSON.stringify(summary, null, 2));
await db.end();
if (summary.created !== S || summary.outOfStock !== N - S || !stock.ok) { console.error('INVARIANT VIOLATED'); process.exit(1); }
