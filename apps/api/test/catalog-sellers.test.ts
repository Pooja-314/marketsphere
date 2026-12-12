import { describe, it, expect } from 'vitest';
import { api, makeUser, makeProduct } from './helpers.js';
import { query } from '../src/lib/db.js';

const newProduct = (sku: string) => ({ title: 'Emerald Desk Lamp', description: 'Brass and glass desk lamp', categorySlug: 'electronics', brand: 'Lumen',
  variants: [{ sku, name: 'Brass', priceMinor: 8900 }, { sku: `${sku}-B`, name: 'Black', priceMinor: 9200, attributes: { finish: 'matte' } }] });

describe('catalog', () => {
  it('seller creates a product with variants; public search, filters and pagination work', async () => {
    const s = await makeUser('SELLER');
    const sku = `LAMP-${Date.now().toString().slice(-6)}`;
    const r = await api().post('/api/v1/seller/products').set(s.auth).send(newProduct(sku));
    expect(r.status).toBe(201);
    const search = await api().get('/api/v1/products').query({ q: 'desk lamp', pageSize: 5 });
    expect(search.status).toBe(200);
    expect(search.body.data.some((p: any) => p.id === r.body.data.id)).toBe(true);
    expect(search.body.meta).toMatchObject({ page: 1, pageSize: 5 });
    const priced = await api().get('/api/v1/products').query({ minPrice: 8900, maxPrice: 8900, sellerId: s.sellerId });
    expect(priced.body.data).toHaveLength(1);
    const detail = await api().get(`/api/v1/products/${r.body.data.id}`);
    expect(detail.body.data.variants).toHaveLength(2);
    expect(detail.body.data.search_tsv).toBeUndefined();
  });
  it('validates catalog input: duplicate SKU, bad SKU format, unknown category, negative price', async () => {
    const s = await makeUser('SELLER');
    const sku = `DUP-${Date.now().toString().slice(-6)}`;
    await api().post('/api/v1/seller/products').set(s.auth).send(newProduct(sku));
    expect((await api().post('/api/v1/seller/products').set(s.auth).send(newProduct(sku))).status).toBe(409);
    expect((await api().post('/api/v1/seller/products').set(s.auth).send({ ...newProduct('x'), variants: [{ sku: 'bad sku!', name: 'x', priceMinor: 1 }] })).status).toBe(422);
    expect((await api().post('/api/v1/seller/products').set(s.auth).send({ ...newProduct(`${sku}Z`), categorySlug: 'nope' })).body.error.code).toBe('UNKNOWN_CATEGORY');
    expect((await api().post('/api/v1/seller/products').set(s.auth).send({ ...newProduct(`${sku}Y`), variants: [{ sku: `${sku}Y`, name: 'x', priceMinor: -5 }] })).status).toBe(422);
  });
  it('search input is parameterised (SQL injection strings are harmless)', async () => {
    const r = await api().get('/api/v1/products').query({ q: "'; DROP TABLE products; --" });
    expect(r.status).toBe(200);
    expect((await query(`SELECT count(*)::int n FROM products`)).rows[0].n).toBeGreaterThan(0);
    expect((await api().get('/api/v1/products').query({ pageSize: 1000 })).status).toBe(422);
  });
  it('admin moderation hides a product from the storefront; owner still sees it', async () => {
    const s = await makeUser('SELLER'); const admin = await makeUser('ADMIN');
    const p = await makeProduct(s, 3);
    expect((await api().patch(`/api/v1/admin/products/${p.productId}/moderation`).set(admin.auth).send({ status: 'BLOCKED', reason: 'Counterfeit report' })).status).toBe(200);
    expect((await api().get(`/api/v1/products/${p.productId}`)).status).toBe(404);
    expect((await api().get(`/api/v1/products/${p.productId}`).set(s.auth)).status).toBe(200);
    expect((await api().patch(`/api/v1/seller/products/${p.productId}`).set(s.auth).send({ status: 'ACTIVE' })).status).toBe(403);
    expect((await query(`SELECT count(*)::int n FROM audit_logs WHERE action = 'product.moderate' AND entity_id = $1`, [p.productId])).rows[0].n).toBe(1);
  });
});

describe('seller onboarding and safe uploads', () => {
  const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
  it('apply -> upload document -> admin approves -> user becomes seller', async () => {
    const u = await makeUser('CUSTOMER'); const admin = await makeUser('ADMIN');
    const a = await api().post('/api/v1/seller-applications').set(u.auth).send({ businessName: 'Kiln & Co', taxId: 'GST-123456', contactPhone: '+91 98765 43210' });
    expect(a.status).toBe(201);
    expect((await api().post('/api/v1/seller-applications').set(u.auth).send({ businessName: 'Again', taxId: 'GST-999999', contactPhone: '+91 98765 43210' })).body.error.code).toBe('APPLICATION_PENDING');
    const up = await api().post(`/api/v1/seller-applications/${a.body.data.id}/documents`).set(u.auth).attach('file', PDF, { filename: 'gst.pdf', contentType: 'application/pdf' });
    expect(up.status).toBe(201);
    const d = await api().post(`/api/v1/admin/seller-applications/${a.body.data.id}/decision`).set(admin.auth).send({ decision: 'APPROVE', commissionBps: 900 });
    expect(d.body.data.status).toBe('APPROVED');
    expect((await query(`SELECT role FROM users WHERE id = $1`, [u.id])).rows[0].role).toBe('SELLER');
    expect((await api().post(`/api/v1/admin/seller-applications/${a.body.data.id}/decision`).set(admin.auth).send({ decision: 'REJECT' })).body.error.code).toBe('ALREADY_DECIDED');
  });
  it('rejects disguised executables, oversize files, and uploads to someone else\'s application', async () => {
    const u = await makeUser('CUSTOMER'), other = await makeUser('CUSTOMER');
    const a = await api().post('/api/v1/seller-applications').set(u.auth).send({ businessName: 'Upload Test', taxId: 'GST-555555', contactPhone: '+1 555 123 4567' });
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100)]);
    expect((await api().post(`/api/v1/seller-applications/${a.body.data.id}/documents`).set(u.auth).attach('file', exe, { filename: 'invoice.pdf', contentType: 'application/pdf' })).body.error.code).toBe('UNSUPPORTED_FILE_TYPE');
    const big = Buffer.concat([PDF, Buffer.alloc(6 * 1024 * 1024)]);
    expect((await api().post(`/api/v1/seller-applications/${a.body.data.id}/documents`).set(u.auth).attach('file', big, 'big.pdf')).status).toBe(413);
    expect((await api().post(`/api/v1/seller-applications/${a.body.data.id}/documents`).set(other.auth).attach('file', PDF, 'x.pdf')).status).toBe(404);
  });
});
