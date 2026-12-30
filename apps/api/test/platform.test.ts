import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { api, makeUser, makeProduct, paidOrder } from './helpers.js';
import { query } from '../src/lib/db.js';
import { computeTotals, commission } from '../src/services/pricing.js';

const fixture = JSON.parse(readFileSync(new URL('../../../packages/shared/fixtures/pricing-cases.json', import.meta.url), 'utf8'));

describe('pricing rules (shared fixture also verified by the Python engine)', () => {
  for (const c of fixture.cases) it(c.name, () => expect(computeTotals(c.input.lines, c.input.country, c.input.coupon ?? null)).toEqual(c.expected));
  it('commission rounding', () => { for (const c of fixture.commissionCases) expect(commission(c.grossMinor, c.bps)).toEqual({ commissionMinor: c.commissionMinor, netMinor: c.netMinor }); });
});

describe('platform hardening', () => {
  it('sets security headers, request ids and hides framework fingerprints', async () => {
    const r = await api().get('/health/live');
    expect(r.headers['x-powered-by']).toBeUndefined();
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-security-policy']).toBeTruthy();
    expect(r.headers['x-request-id']).toMatch(/[\w-]{8,}/);
    expect((await api().get('/health/live').set('X-Request-Id', 'trace-abc-12345')).headers['x-request-id']).toBe('trace-abc-12345');
  });
  it('CORS only allows configured origins', async () => {
    expect((await api().get('/api/v1/categories').set('Origin', 'http://localhost:3000')).headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect((await api().get('/api/v1/categories').set('Origin', 'https://evil.example')).headers['access-control-allow-origin']).toBeUndefined();
  });
  it('malformed JSON, oversized bodies and unknown routes return the standard error envelope without stack traces', async () => {
    const bad = await api().post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{"email":');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('MALFORMED_JSON');
    expect(JSON.stringify(bad.body)).not.toMatch(/at .*\.(ts|js):\d+/);
    const big = await api().post('/api/v1/auth/login').set('Content-Type', 'application/json').send(JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(200_000) }));
    expect(big.status).toBe(413);
    expect((await api().get('/api/v1/nope')).body.error.code).toBe('NOT_FOUND');
    expect((await api().get('/api/v1/products/not-a-uuid')).body.error.code).toBe('INVALID_ID');
  });
  it('readiness reports DB ok and degraded optional dependencies; metrics are exposed', async () => {
    const r = await api().get('/health/ready');
    expect(r.status).toBe(200);
    expect(r.body.checks.database.ok).toBe(true);
    expect(r.body.checks.aiService.ok).toBe(false);
    const m = await api().get('/metrics');
    expect(m.text).toMatch(/ms_http_requests_total/);
  });
  it('dashboards return real aggregates for each role (no 500s)', async () => {
    const [admin, seller, wh, sup] = await Promise.all([makeUser('ADMIN'), makeUser('SELLER'), makeUser('WAREHOUSE'), makeUser('SUPPORT')]);
    const p = await makeProduct(seller, 4, 5000);
    await paidOrder(await makeUser('CUSTOMER'), p.variantId);
    const a = await api().get('/api/v1/admin/analytics/overview').set(admin.auth);
    expect(a.status).toBe(200);
    expect(a.body.data.revenueByDay).toHaveLength(30);
    expect(a.body.data.kpis.gmv_minor).toBeGreaterThan(0);
    const s = await api().get('/api/v1/seller/analytics').set(seller.auth);
    expect(s.body.data.kpis.gross_minor).toBe(5000);
    expect((await api().get('/api/v1/warehouse/overview').set(wh.auth)).status).toBe(200);
    expect((await api().get('/api/v1/support/overview').set(sup.auth)).status).toBe(200);
    expect((await api().get('/api/v1/admin/ops/reconciliation').set(admin.auth)).status).toBe(200);
    expect((await api().get('/api/v1/admin/analytics/overview').set(seller.auth)).status).toBe(403);
  });
  it('OpenAPI document is served', async () => {
    const r = await api().get('/api/v1/openapi.json');
    expect(r.body.openapi).toMatch(/^3\./);
  });
});

describe('AI graceful degradation (AI service is unreachable in this test run)', () => {
  it('recommendations fall back to deterministic popularity ranking', async () => {
    const r = await api().get('/api/v1/recommendations?limit=4');
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ strategy: 'popularity_fallback', fallback: true });
  });
  it('assistant returns a safe 503 and the core checkout keeps working', async () => {
    const c = await makeUser('CUSTOMER');
    const r = await api().post('/api/v1/ai/assistant/chat').set(c.auth).send({ message: 'Where is my order?' });
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('AI_UNAVAILABLE');
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 2);
    expect((await paidOrder(c, p.variantId)).id).toBeTruthy();
  });
  it('a feature flag can disable AI without affecting anything else', async () => {
    const admin = await makeUser('ADMIN'); const c = await makeUser('CUSTOMER');
    await api().patch('/api/v1/admin/feature-flags/ai.assistant').set(admin.auth).send({ enabled: false, note: 'incident drill' });
    expect((await api().post('/api/v1/ai/assistant/chat').set(c.auth).send({ message: 'hi there' })).body.error.code).toBe('AI_DISABLED');
    await api().patch('/api/v1/admin/feature-flags/ai.assistant').set(admin.auth).send({ enabled: true });
    expect((await query(`SELECT count(*)::int n FROM audit_logs WHERE action = 'feature_flag.update'`)).rows[0].n).toBeGreaterThanOrEqual(2);
  });
  it('feed import reports the processing service as unavailable instead of failing silently', async () => {
    const s = await makeUser('SELLER');
    const r = await api().post('/api/v1/seller/feeds/import').set(s.auth).attach('file', Buffer.from('sku,title\nA-1,x'), 'feed.csv');
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('FEED_SERVICE_UNAVAILABLE');
  });
});

describe('schema guards (regression protection for incidents)', () => {
  it('critical indexes and integrity constraints exist', async () => {
    const idx = (await query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`)).rows.map((r) => r.indexname);
    for (const name of ['products_search_idx', 'products_title_trgm_idx', 'carts_one_active_uq', 'payments_one_success_per_order_uq', 'refunds_one_per_return_uq',
      'orders_pending_expiry_idx', 'reservations_active_expiry_idx', 'document_chunks_embedding_idx']) expect(idx, `missing index ${name}`).toContain(name);
    const checks = (await query(`SELECT conname FROM pg_constraint WHERE contype = 'c'`)).rows.map((r) => r.conname);
    expect(checks).toContain('inventory_reserved_le_on_hand');
    const uniq = (await query(`SELECT conname FROM pg_constraint WHERE contype = 'u' AND conrelid = 'payment_events'::regclass`)).rows;
    expect(uniq.length).toBeGreaterThan(0); // (provider, event_id) dedupe
  });
});

describe('login rate limit (10 attempts per IP+email in each clock minute)', () => {
  const MINUTE_START = Date.parse('2026-01-01T12:00:00Z');
  const at = (seconds: number) => vi.setSystemTime(MINUTE_START + seconds * 1000);
  const attempt = (email: string) => api().post('/api/v1/auth/login').send({ email, password: 'WrongPassword1' });
  const attempts = async (email: string, count: number) => {
    const codes: number[] = [];
    for (let i = 0; i < count; i++) codes.push((await attempt(email)).status);
    return codes;
  };
  const allowed = (count: number) => Array(count).fill(401);

  beforeEach(() => {
    // Only Date is faked: the limiter reads it, while HTTP and the database need real timers.
    vi.useFakeTimers({ toFake: ['Date'] });
    process.env.RATE_LIMIT_DISABLED = 'false';
  });
  afterEach(() => {
    process.env.RATE_LIMIT_DISABLED = 'true';
    vi.useRealTimers();
  });

  it('blocks the 11th attempt in one window with Retry-After, and only for that email', async () => {
    at(0);
    expect(await attempts('same-window@test.dev', 5)).toEqual(allowed(5));
    at(59.999);
    expect(await attempts('same-window@test.dev', 5)).toEqual(allowed(5));
    const blocked = await attempt('same-window@test.dev');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(blocked.headers['retry-after']).toBe('60');
    expect((await attempt('someone-else@test.dev')).status).toBe(401);
  });

  // Regression: 12 attempts split over a minute change used to fail this suite at random.
  it('counts each window separately when attempts straddle a minute boundary', async () => {
    at(59.9);
    expect(await attempts('straddle@test.dev', 6)).toEqual(allowed(6));
    at(60);
    expect(await attempts('straddle@test.dev', 12)).toEqual([...allowed(10), 429, 429]);
  });

  it('allows attempts again once the window has expired', async () => {
    at(0);
    expect((await attempts('expiry@test.dev', 11)).at(-1)).toBe(429);
    at(59.999);
    expect((await attempt('expiry@test.dev')).status).toBe(429);
    at(60);
    expect((await attempt('expiry@test.dev')).status).toBe(401);
  });
});
