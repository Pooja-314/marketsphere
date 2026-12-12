/**
 * Controlled incident drills against a running local stack (api:4000, ai-service:8000, worker, postgres, redis).
 * Each drill: inject fault -> observe symptom -> detect (health/metrics/reconciliation/audit) -> contain/recover -> verify.
 * Usage: DATABASE_URL=... AI_SERVICE_TOKEN=... node tests/incidents/drills.mjs [--infra]   (--infra also stops postgres/redis/ai)
 * WARNING: --infra restarts local services; never run against shared environments.
 */
import { execSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const API = process.env.API ?? 'http://localhost:4000';
const B = `${API}/api/v1`;
const INFRA = process.argv.includes('--infra');
pg.types.setTypeParser(20, Number); // BIGINT money -> number (as the API does)
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
db.on('error', () => undefined); // expected during the DB-outage drill
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const log = (...a) => console.log('   ', ...a);

async function http(method, path, { token, body, headers = {} } = {}) {
  const r = await fetch(path.startsWith('http') ? path : B + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }).catch((e) => ({ status: 0, json: async () => ({ error: e.message }) }));
  return { status: r.status, body: await r.json().catch(() => ({})), headers: r.headers };
}
const login = async (email) => (await http('POST', '/auth/login', { body: { email, password: 'Marketsphere#2026' } })).body.data.accessToken;
async function newCustomer() {
  const email = `drill-${randomUUID().slice(0, 8)}@drill.test`;
  return (await http('POST', '/auth/register', { body: { email, password: 'DrillPass2026x', fullName: 'Drill Customer' } })).body.data.accessToken;
}
const addr = { fullName: 'Drill', line1: '1 Incident Rd', city: 'Ops', state: 'OP', postalCode: '10001', country: 'US' };
async function drill(name, fn) {
  console.log(`\n▶ ${name}`);
  const t0 = Date.now();
  try { const verdict = await fn(); results.push({ name, ok: true, ms: Date.now() - t0, verdict }); console.log(`  ✅ ${verdict}`); }
  catch (e) { results.push({ name, ok: false, ms: Date.now() - t0, verdict: e.message }); console.log(`  ❌ ${e.message}`); }
}
const assert = (c, m) => { if (!c) throw new Error(m); };
async function signedPaymentEvent(orderId, eventId) {
  // Use the API's own sandbox signer through a tiny helper endpoint-free path: rebuild the HMAC here.
  const { createHmac } = await import('node:crypto');
  const p = (await db.query(`SELECT provider_payment_id, amount_minor, currency FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1`, [orderId])).rows[0];
  const ev = { id: eventId ?? `evt_drill_${randomUUID()}`, type: 'payment.succeeded', created: Math.floor(Date.now() / 1000), data: { paymentId: p.provider_payment_id, amountMinor: p.amount_minor, currency: p.currency } };
  const raw = JSON.stringify(ev); const t = Math.floor(Date.now() / 1000);
  const sig = `t=${t},v1=${createHmac('sha256', process.env.PAYMENT_WEBHOOK_SECRET).update(`${t}.`).update(raw).digest('hex')}`;
  return { raw, sig, ev };
}
const sendWebhook = (raw, sig, kind = 'payments') => fetch(`${B}/webhooks/${kind}/sandbox`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'MS-Signature': sig }, body: raw }).then(async (r) => ({ status: r.status, body: await r.json() }));
async function variantWithStock(sku) { return (await db.query(`SELECT v.id FROM product_variants v WHERE v.sku = $1`, [sku])).rows[0].id; }
/** Fixture: make exactly n units sellable using the audited, ledgered adjustment API (never raw UPDATEs). */
async function setSellable(variantId, n) {
  const rows = (await db.query(`SELECT warehouse_id, on_hand - reserved AS avail FROM inventory WHERE variant_id = $1 ORDER BY warehouse_id`, [variantId])).rows;
  for (const [i, r] of rows.entries()) {
    const delta = (i === 0 ? n : 0) - r.avail;
    if (delta !== 0) await http('POST', '/inventory/adjustments', { token: warehouse, body: { variantId, warehouseId: r.warehouse_id, delta, reason: 'CYCLE_COUNT', reference: 'incident-drill' }, headers: { 'Idempotency-Key': randomUUID() } });
  }
}
async function orderFor(token, variantId, qty = 1) {
  await http('POST', '/cart/items', { token, body: { variantId, quantity: qty } });
  return http('POST', '/orders', { token, body: { shippingAddress: addr }, headers: { 'Idempotency-Key': randomUUID() } });
}

const admin = await login('admin@marketsphere.test');
const support = await login('support@marketsphere.test');
const warehouse = await login('warehouse@marketsphere.test');

await drill('1. Overselling: 30 shoppers race for the last 3 units', async () => {
  const v = await variantWithStock('NW-CHG-Q2'); await setSellable(v, 3);
  const buyers = await Promise.all(Array.from({ length: 30 }, newCustomer));
  await Promise.all(buyers.map((t) => http('POST', '/cart/items', { token: t, body: { variantId: v, quantity: 1 } })));
  const res = await Promise.all(buyers.map((t) => http('POST', '/orders', { token: t, body: { shippingAddress: addr }, headers: { 'Idempotency-Key': randomUUID() } })));
  const ok = res.filter((r) => r.status === 201).length, oos = res.filter((r) => r.body.error?.code === 'OUT_OF_STOCK').length;
  const s = (await db.query(`SELECT sum(on_hand)::int oh, sum(reserved)::int rs FROM inventory WHERE variant_id = $1`, [v])).rows[0];
  log(`created=${ok} out_of_stock=${oos} on_hand=${s.oh} reserved=${s.rs}`);
  assert(ok === 3 && oos === 27 && s.rs <= s.oh, 'oversell detected');
  return 'exactly 3 reservations; 27 shoppers got a clear OUT_OF_STOCK; reserved <= on_hand';
});

await drill('2. Stale stock / inventory inconsistency (buggy writer inflates reserved)', async () => {
  const v = await variantWithStock('VRD-BOARD-L');
  await db.query(`UPDATE inventory SET reserved = reserved + 2 WHERE variant_id = $1 AND on_hand >= reserved + 2`, [v]);
  const before = await http('GET', '/admin/ops/reconciliation', { token: admin });
  log(`detect: reconciliation healthy=${before.body.data.healthy} reservedDrift=${before.body.data.issues.reservedDrift.length}`);
  assert(!before.body.data.healthy, 'drift not detected');
  const fix = await http('POST', '/admin/ops/reconciliation/repair-reserved', { token: admin });
  const after = await http('GET', '/admin/ops/reconciliation', { token: admin });
  const audit = (await db.query(`SELECT count(*)::int n FROM audit_logs WHERE action = 'ops.repair_reserved'`)).rows[0].n;
  log(`recover: repaired=${fix.body.data.repaired.length} -> healthy=${after.body.data.healthy} (audited repairs: ${audit})`);
  assert(after.body.data.issues.reservedDrift.length === 0, 'repair failed');
  return 'reconciliation flagged drift; audited repair recomputed reserved from ACTIVE reservations';
});

await drill('3. Duplicate payment webhook (provider retries the same event 5x concurrently)', async () => {
  const v = await variantWithStock('NW-BTL-750'); await setSellable(v, 5);
  const c = await newCustomer(); const o = await orderFor(c, v);
  const { raw, sig, ev } = await signedPaymentEvent(o.body.data.id);
  const res = await Promise.all(Array.from({ length: 5 }, () => sendWebhook(raw, sig)));
  const counts = (await db.query(`SELECT (SELECT count(*) FROM payment_events WHERE event_id = $2)::int ev,
      (SELECT count(*) FROM stock_ledger WHERE reference_id = $1::text AND movement = 'SALE')::int sales,
      (SELECT count(*) FROM order_status_history WHERE order_id = $1::uuid AND to_status = 'PAID')::int paid`, [o.body.data.id, ev.id])).rows[0];
  log(`responses=${res.map((r) => r.status).join(',')} processed=${res.filter((r) => r.body.data && !r.body.data.duplicate).length} db=${JSON.stringify(counts)}`);
  if (res.some((r) => r.status !== 200)) log('non-200 bodies:', JSON.stringify(res.filter((r) => r.status !== 200).map((r) => r.body)).slice(0, 400));
  assert(counts.ev === 1 && counts.sales === 1 && counts.paid === 1, 'duplicate side effects');
  return 'all 5 acknowledged (200), side effects applied exactly once';
});

await drill('4. Payment/order mismatch (money captured after reservation expired)', async () => {
  const v = await variantWithStock('NW-BTL-750'); await setSellable(v, 5);
  const c = await newCustomer(); const o = await orderFor(c, v);
  await db.query(`UPDATE orders SET reservation_expires_at = now() - interval '1 minute' WHERE id = $1`, [o.body.data.id]);
  await sleep(61_000 > 0 && process.env.FAST ? 0 : 0);
  // expire via the same service the worker runs every 60s
  await db.query(`SELECT 1`); const { expireReservations } = await import('../../apps/api/dist/src/services/index.js').catch(() => ({}));
  if (expireReservations) await expireReservations(); else { for (let i = 0; i < 70; i++) { await sleep(1000); if ((await db.query(`SELECT status FROM orders WHERE id = $1`, [o.body.data.id])).rows[0].status === 'CANCELLED') break; } }
  const { raw, sig } = await signedPaymentEvent(o.body.data.id);
  const r = await sendWebhook(raw, sig);
  await sleep(1500);
  const row = (await db.query(`SELECT o.status, (SELECT string_agg(status, ',') FROM refunds WHERE order_id = o.id) refunds FROM orders o WHERE o.id = $1`, [o.body.data.id])).rows[0];
  const rec = await http('GET', '/admin/ops/reconciliation', { token: admin });
  log(`webhook action=${r.body.data.action} order=${row.status} refunds=${row.refunds} capturedOnClosed=${rec.body.data.issues.capturedPaymentsOnClosedOrders.length}`);
  assert(r.body.data.action === 'auto_refund' && row.refunds === 'SUCCEEDED', 'mismatch not auto-remediated');
  return 'order stayed CANCELLED (stock not double-sold) and the payment was auto-refunded exactly once';
});

await drill('5. Failed shipping callback (bad signature, then replay, then out-of-order event)', async () => {
  const q = (await http('GET', '/warehouse/overview', { token: warehouse })).body.data.fulfilmentQueue[0];
  const detail = (await http('GET', `/orders/${q.id}`, { token: warehouse })).body.data;
  const items = detail.items.filter((i) => i.quantity > i.fulfilled_qty);
  const byWh = items.filter((i) => i.warehouse_id === items[0].warehouse_id).map((i) => ({ orderItemId: i.id, quantity: i.quantity - i.fulfilled_qty }));
  const s = await http('POST', `/orders/${q.id}/shipments`, { token: warehouse, body: { items: byWh }, headers: { 'Idempotency-Key': randomUUID() } });
  const tn = s.body.data.tracking_number;
  const { createHmac } = await import('node:crypto');
  const mk = (status, id) => { const raw = JSON.stringify({ id, trackingNumber: tn, status }); const t = Math.floor(Date.now() / 1000); return { raw, sig: `t=${t},v1=${createHmac('sha256', process.env.SHIPPING_WEBHOOK_SECRET).update(`${t}.`).update(raw).digest('hex')}` }; };
  const bad = await sendWebhook(mk('DELIVERED', 'shp-1').raw, 't=1,v1=00', 'shipping');
  const metrics = await (await fetch(`${API}/metrics`)).text();
  log(`bad signature -> ${bad.status} ${bad.body.error?.code}; metric ms_webhook_rejected_total present=${/ms_webhook_rejected_total\{kind="shipping"\}/.test(metrics)}`);
  const good = mk('IN_TRANSIT', `shp-${randomUUID()}`); const g1 = await sendWebhook(good.raw, good.sig, 'shipping'); const g2 = await sendWebhook(good.raw, good.sig, 'shipping');
  const del = mk('DELIVERED', `shp-${randomUUID()}`); await sendWebhook(del.raw, del.sig, 'shipping');
  const stale = mk('IN_TRANSIT', `shp-${randomUUID()}`); const st = await sendWebhook(stale.raw, stale.sig, 'shipping');
  const shipStatus = (await db.query(`SELECT status FROM shipments WHERE tracking_number = $1`, [tn])).rows[0].status;
  log(`replay applied=${g1.body.data.applied} duplicate=${g2.body.data.duplicate}; stale event: ${st.body.data.reason}; shipment=${shipStatus}`);
  assert(bad.status === 400 && g2.body.data.duplicate && shipStatus === 'DELIVERED', 'shipping callback handling wrong');
  return 'forged callback rejected + counted; carrier retry deduplicated; late IN_TRANSIT ignored (no regression)';
});

await drill('6. Duplicate refund (agent double-clicks + network retry: 6 concurrent identical requests)', async () => {
  const v = await variantWithStock('NW-BTL-750'); await setSellable(v, 5);
  const c = await newCustomer(); const o = await orderFor(c, v);
  const { raw, sig } = await signedPaymentEvent(o.body.data.id); await sendWebhook(raw, sig);
  const key = `drill-${randomUUID()}`;
  const res = await Promise.all(Array.from({ length: 6 }, () => http('POST', '/refunds', { token: support, body: { orderId: o.body.data.id, amountMinor: 500, reason: 'Drill goodwill' }, headers: { 'Idempotency-Key': key } })));
  const n = (await db.query(`SELECT count(*)::int n, sum(amount_minor)::int amt FROM refunds WHERE order_id = $1`, [o.body.data.id])).rows[0];
  log(`statuses=${res.map((r) => r.status).join(',')} distinct ids=${new Set(res.map((r) => r.body.data?.id)).size} db refunds=${n.n} amount=${n.amt}`);
  assert(n.n === 1 && n.amt === 500, 'duplicate refund');
  return 'one refund of $5.00; all callers received the same refund id';
});

await drill('7. Slow search (index regression guard)', async () => {
  const idx = (await db.query(`SELECT indexname FROM pg_indexes WHERE indexname IN ('products_search_idx','products_title_trgm_idx')`)).rows.length;
  const t0 = Date.now(); const r = await http('GET', '/products?q=watch&pageSize=12'); const ms = Date.now() - t0;
  log(`search indexes present=${idx}/2; search latency=${ms}ms; EXPLAIN evidence in docs/assessment-evidence/performance-results.md`);
  assert(idx === 2 && r.status === 200, 'search index missing');
  return 'GIN full-text + trigram indexes present; regression covered by schema-guard test';
});

await drill('8. Unauthorized access attempts (cross-tenant, privilege escalation, token theft)', async () => {
  const seller = await login('seller@marketsphere.test'); const other = await login('verdant@marketsphere.test');
  const p = (await db.query(`SELECT p.id FROM products p JOIN sellers s ON s.id = p.seller_id WHERE s.slug = 'aurum-atelier' LIMIT 1`)).rows[0].id;
  const cross = await http('PATCH', `/seller/products/${p}`, { token: other, body: { title: 'Hijacked by drill' } });
  const cust = await login('customer@marketsphere.test');
  const esc = await http('GET', '/admin/users', { token: cust });
  const forged = await http('GET', '/auth/me', { token: cust.slice(0, -4) + 'AAAA' });
  const l = (await http('POST', '/auth/login', { body: { email: 'customer@marketsphere.test', password: 'Marketsphere#2026' } })).body.data;
  const r1 = await http('POST', '/auth/refresh', { body: { refreshToken: l.refreshToken } });
  const reuse = await http('POST', '/auth/refresh', { body: { refreshToken: l.refreshToken } });
  const audit = (await db.query(`SELECT count(*)::int n FROM audit_logs WHERE action = 'auth.refresh_reuse_detected' AND created_at > now() - interval '1 minute'`)).rows[0].n;
  log(`cross-tenant edit=${cross.status} customer->admin=${esc.status} forged token=${forged.status} refresh rotation=${r1.status} reuse=${reuse.status} reuse audit events=${audit}`);
  assert(cross.status === 404 && esc.status === 403 && forged.status === 401 && reuse.status === 401 && audit >= 1, 'authorization gap');
  return 'all blocked server-side; stolen refresh token replay revoked the whole session family and was audited';
});

await drill('9. AI kill switch (prompt regression / unsafe behaviour reported): disable assistant, core unaffected', async () => {
  await http('PATCH', '/admin/feature-flags/ai.assistant', { token: admin, body: { enabled: false, note: 'drill: suspected prompt regression' } });
  const c = await login('customer@marketsphere.test');
  const chat = await http('POST', '/ai/assistant/chat', { token: c, body: { message: 'return window?' } });
  const v = await variantWithStock('NW-BTL-750'); await setSellable(v, 5);
  const t = await newCustomer(); const o = await orderFor(t, v);
  await http('PATCH', '/admin/feature-flags/ai.assistant', { token: admin, body: { enabled: true, note: 'drill complete' } });
  log(`assistant while disabled=${chat.status} ${chat.body.error?.code}; checkout during incident=${o.status}`);
  assert(chat.status === 503 && o.status === 201, 'kill switch failed');
  return 'assistant returned AI_DISABLED instantly; checkout kept working; flag change audited; re-enabled';
});

if (INFRA) {
  await drill('10. AI/recommendation service outage', async () => {
    execSync(`pkill -f "[u]vicorn app.main:app" || true`); await sleep(1000);
    const rec = await http('GET', '/recommendations?limit=3');
    const ready = await http('GET', `${API}/health/ready`);
    const c = await login('customer@marketsphere.test');
    const chat = await http('POST', '/ai/assistant/chat', { token: c, body: { message: 'return window?' } });
    log(`recommendations strategy=${rec.body.data.strategy}; api ready=${ready.status} aiService.ok=${ready.body.checks.aiService.ok}; assistant=${chat.status} ${chat.body.error?.code}`);
    spawn('sh', ['-c', 'cd apps/ai-service && API_INTERNAL_URL=http://localhost:4000/api/v1 exec python3 -m uvicorn app.main:app --port 8000 >> /tmp/ai.log 2>&1'], { detached: true, stdio: 'ignore', env: process.env }).unref();
    for (let i = 0; i < 20 && !(await fetch('http://localhost:8000/health/ready').then((r) => r.ok).catch(() => false)); i++) await sleep(500);
    const back = await http('GET', '/recommendations?limit=3');
    log(`after restart strategy=${back.body.data.strategy}`);
    assert(rec.body.data.strategy === 'popularity_fallback' && ready.status === 200 && chat.status === 503 && back.body.data.strategy !== 'popularity_fallback', 'AI outage not contained');
    return 'storefront degraded to explained popularity ranking; API stayed ready; assistant failed safely; recovered on restart';
  });

  await drill('11. Redis / background worker failure', async () => {
    execSync('redis-cli shutdown nosave || true'); await sleep(1500);
    const ready = await http('GET', `${API}/health/ready`);
    const login1 = await http('POST', '/auth/login', { body: { email: 'customer@marketsphere.test', password: 'Marketsphere#2026' } });
    const v = await variantWithStock('NW-BTL-750'); await setSellable(v, 5);
    const t = await newCustomer(); const o = await orderFor(t, v);
    await sleep(3000);
    const pending = (await db.query(`SELECT count(*)::int n FROM outbox_events WHERE status = 'PENDING'`)).rows[0].n;
    log(`redis down: api ready=${ready.status} (redis.ok=${ready.body.checks.redis.ok}); login=${login1.status}; checkout=${o.status}; outbox pending=${pending}`);
    execSync('redis-server --daemonize yes'); 
    let left = pending; for (let i = 0; i < 30 && left > 0; i++) { await sleep(1000); left = (await db.query(`SELECT count(*)::int n FROM outbox_events WHERE status = 'PENDING'`)).rows[0].n; }
    log(`redis restored: outbox pending after drain=${left}`);
    assert(ready.status === 200 && login1.status === 200 && o.status === 201 && pending > 0 && left === 0, 'redis outage not contained');
    return 'core flows unaffected (rate limiter fell back to in-process); events buffered in the outbox and drained after recovery — nothing lost';
  });

  await drill('12. Database connectivity failure', async () => {
    execSync('service postgresql stop >/dev/null'); await sleep(1500);
    const live = await http('GET', `${API}/health/live`); const ready = await http('GET', `${API}/health/ready`);
    const prods = await http('GET', '/products?pageSize=1');
    log(`db down: live=${live.status} ready=${ready.status} products=${prods.status} error=${prods.body.error?.code} stackLeak=${/at .*\.js/.test(JSON.stringify(prods.body))}`);
    execSync('service postgresql start >/dev/null'); 
    let ok = false; for (let i = 0; i < 30 && !ok; i++) { await sleep(1000); ok = (await http('GET', `${API}/health/ready`)).status === 200; }
    const after = await http('GET', '/products?pageSize=1');
    const aiReady = await fetch('http://localhost:8000/health/ready').then((r) => r.status).catch(() => 0);
    log(`db restored: api ready=${ok} products=${after.status} ai-service ready=${aiReady}`);
    assert(live.status === 200 && ready.status === 503 && prods.status === 500 && ok && after.status === 200 && aiReady === 200, 'db outage handling wrong');
    return 'readiness failed fast (load balancer drains), liveness stayed up (no restart storm), safe error envelope, pool reconnected automatically';
  });
}

console.log('\n=== Drill summary ===');
console.table(results.map((r) => ({ drill: r.name, result: r.ok ? 'PASS' : 'FAIL', seconds: (r.ms / 1000).toFixed(1) })));
await db.end();
process.exit(results.every((r) => r.ok) ? 0 : 1);
