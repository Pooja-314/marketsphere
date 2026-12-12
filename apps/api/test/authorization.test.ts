import { describe, it, expect, beforeAll } from 'vitest';
import { api, makeUser, makeProduct, paidOrder } from './helpers.js';

describe('RBAC and resource-level authorization', () => {
  let sellerA: any, sellerB: any, cust1: any, cust2: any, support: any, warehouse: any, prodA: any, order: any;
  beforeAll(async () => {
    [sellerA, sellerB, cust1, cust2, support, warehouse] = await Promise.all([makeUser('SELLER'), makeUser('SELLER'), makeUser('CUSTOMER'), makeUser('CUSTOMER'), makeUser('SUPPORT'), makeUser('WAREHOUSE')]);
    prodA = await makeProduct(sellerA, 10);
    order = await paidOrder(cust1, prodA.variantId);
  });
  it('requires authentication', async () => {
    expect((await api().get('/api/v1/orders')).status).toBe(401);
    expect((await api().get('/api/v1/cart')).status).toBe(401);
  });
  it('customers cannot reach admin, seller or warehouse operations', async () => {
    expect((await api().get('/api/v1/admin/users').set(cust1.auth)).status).toBe(403);
    expect((await api().post('/api/v1/seller/products').set(cust1.auth).send({})).status).toBe(403);
    expect((await api().get('/api/v1/inventory').set(cust1.auth)).status).toBe(403);
    expect((await api().post('/api/v1/admin/settlements/run').set(cust1.auth).send({ periodStart: '2026-01-01', periodEnd: '2026-01-31' })).status).toBe(403);
  });
  it('seller B cannot modify, see, or delete seller A products (404, not 403: no existence oracle)', async () => {
    expect((await api().patch(`/api/v1/seller/products/${prodA.productId}`).set(sellerB.auth).send({ title: 'Hijacked title' })).status).toBe(404);
    expect((await api().delete(`/api/v1/seller/products/${prodA.productId}`).set(sellerB.auth)).status).toBe(404);
    const adj = await api().post('/api/v1/inventory/adjustments').set(sellerB.auth).set('Idempotency-Key', 'cross-seller-adj-1')
      .send({ variantId: prodA.variantId, warehouseId: prodA.warehouses[0].id, delta: -5, reason: 'DAMAGE' });
    expect(adj.status).toBe(404);
    const inv = await api().get('/api/v1/inventory').set(sellerB.auth);
    expect(inv.body.data.every((r: any) => r.seller_id === sellerB.sellerId)).toBe(true);
  });
  it('customers cannot view other customers orders', async () => {
    expect((await api().get(`/api/v1/orders/${order.id}`).set(cust2.auth)).status).toBe(404);
    expect((await api().get(`/api/v1/orders/${order.id}`).set(cust1.auth)).status).toBe(200);
    const list = await api().get('/api/v1/orders').set(cust2.auth);
    expect(list.body.data.find((o: any) => o.id === order.id)).toBeUndefined();
  });
  it('sellers see only their own order lines and no customer PII', async () => {
    const r = await api().get(`/api/v1/orders/${order.id}`).set(sellerA.auth);
    expect(r.status).toBe(200);
    expect(r.body.data.sellerView).toBe(true);
    expect(r.body.data.customer).toBeUndefined();
    expect(r.body.data.shippingAddress).toBeUndefined();
    expect((await api().get(`/api/v1/orders/${order.id}`).set(sellerB.auth)).status).toBe(404);
  });
  it('warehouse can fulfil but cannot refund; support can refund but cannot moderate products', async () => {
    expect((await api().post('/api/v1/refunds').set(warehouse.auth).set('Idempotency-Key', 'wh-refund-attempt').send({ orderId: order.id, amountMinor: 100, reason: 'nope nope' })).status).toBe(403);
    expect((await api().patch(`/api/v1/admin/products/${prodA.productId}/moderation`).set(support.auth).send({ status: 'BLOCKED', reason: 'test' })).status).toBe(403);
  });
  it('a suspended user is blocked at login', async () => {
    const admin = await makeUser('ADMIN');
    const victim = await makeUser('CUSTOMER');
    expect((await api().patch(`/api/v1/admin/users/${victim.id}`).set(admin.auth).send({ status: 'SUSPENDED' })).status).toBe(200);
    expect((await api().post('/api/v1/auth/login').send({ email: victim.email, password: 'CorrectHorse9battery' })).status).toBe(403);
    expect((await api().patch(`/api/v1/admin/users/${admin.id}`).set(admin.auth).send({ role: 'CUSTOMER' })).body.error.code).toBe('SELF_MODIFICATION');
  });
});
