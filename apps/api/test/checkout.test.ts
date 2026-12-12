import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { api, makeUser, makeProduct, addToCart, checkout, stockOf, address } from './helpers.js';
import { query } from '../src/lib/db.js';

describe('cart and checkout', () => {
  it('cart validates input and enforces per-item quantity limits', async () => {
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 50);
    const c = await makeUser('CUSTOMER');
    expect((await addToCart(c, 'not-a-uuid')).status).toBe(422);
    expect((await addToCart(c, p.variantId, 0)).status).toBe(422);
    expect((await addToCart(c, randomUUID())).status).toBe(404);
    await addToCart(c, p.variantId, 15);
    const over = await addToCart(c, p.variantId, 10);
    expect(over.body.error.code).toBe('QUANTITY_LIMIT');
    const upd = await api().patch(`/api/v1/cart/items/${p.variantId}`).set(c.auth).send({ quantity: 3 });
    expect(upd.body.data.itemCount).toBe(3);
  });

  it('server computes totals (client-sent prices are ignored) and checkout is idempotent per key', async () => {
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 10, 1999);
    const c = await makeUser('CUSTOMER');
    await addToCart(c, p.variantId, 2);
    const key = randomUUID();
    const first = await checkout(c, key, { totalMinor: 1, subtotalMinor: 1 });
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({ subtotalMinor: 3998, shippingMinor: 599, taxMinor: 330, totalMinor: 4927, status: 'PENDING_PAYMENT' });
    const again = await checkout(c, key);
    expect(again.status).toBe(200);
    expect(again.body.data.id).toBe(first.body.data.id);
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 10, reserved: 2 });
    expect((await checkout(c)).body.error.code).toBe('CART_EMPTY'); // cart was converted
  });

  it('requires an Idempotency-Key and a valid address', async () => {
    const c = await makeUser('CUSTOMER');
    expect((await api().post('/api/v1/orders').set(c.auth).send({ shippingAddress: address })).body.error.message).toMatch(/Idempotency-Key/);
    expect((await api().post('/api/v1/orders').set(c.auth).set('Idempotency-Key', randomUUID()).send({ shippingAddress: { ...address, country: 'USA' } })).status).toBe(422);
  });

  it('rejects items that became unavailable between cart and checkout', async () => {
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 10);
    const c = await makeUser('CUSTOMER');
    await addToCart(c, p.variantId, 1);
    await query(`UPDATE products SET status = 'ARCHIVED' WHERE id = $1`, [p.productId]);
    expect((await checkout(c)).body.error.code).toBe('ITEM_UNAVAILABLE');
  });

  describe('discount abuse protection', () => {
    it('enforces per-user limit, global cap, min subtotal, and releases a redemption when an unpaid order is cancelled', async () => {
      const admin = await makeUser('ADMIN');
      const code = `ONCE${Date.now().toString().slice(-6)}`;
      expect((await api().post('/api/v1/coupons').set(admin.auth).send({ code, type: 'PERCENT', value: 10, maxRedemptions: 2, perUserLimit: 1, minSubtotalMinor: 1000 })).status).toBe(201);
      const s = await makeUser('SELLER'); const p = await makeProduct(s, 100, 5000);
      const c1 = await makeUser('CUSTOMER'), c2 = await makeUser('CUSTOMER'), c3 = await makeUser('CUSTOMER');
      await addToCart(c1, p.variantId);
      const o1 = await checkout(c1, randomUUID(), { couponCode: code });
      expect(o1.body.data.discountMinor).toBe(500);
      await addToCart(c1, p.variantId);
      expect((await checkout(c1, randomUUID(), { couponCode: code })).body.error.code).toBe('COUPON_LIMIT_REACHED');
      await addToCart(c2, p.variantId); expect((await checkout(c2, randomUUID(), { couponCode: code })).status).toBe(201);
      await addToCart(c3, p.variantId); expect((await checkout(c3, randomUUID(), { couponCode: code })).body.error.code).toBe('COUPON_EXHAUSTED');
      // Cancel c1's unpaid order -> redemption voided -> c3 can use it now.
      expect((await api().post(`/api/v1/orders/${o1.body.data.id}/cancel`).set(c1.auth)).status).toBe(200);
      expect((await checkout(c3, randomUUID(), { couponCode: code })).status).toBe(201);
    });
    it('concurrent redemptions cannot exceed the cap', async () => {
      const admin = await makeUser('ADMIN');
      const code = `RACE${Date.now().toString().slice(-6)}`;
      await api().post('/api/v1/coupons').set(admin.auth).send({ code, type: 'FIXED', value: 500, maxRedemptions: 3 });
      const s = await makeUser('SELLER'); const p = await makeProduct(s, 100, 3000);
      const buyers = await Promise.all(Array.from({ length: 8 }, () => makeUser('CUSTOMER')));
      for (const b of buyers) await addToCart(b, p.variantId);
      const res = await Promise.all(buyers.map((b) => checkout(b, randomUUID(), { couponCode: code })));
      expect(res.filter((r) => r.status === 201)).toHaveLength(3);
      expect((await query(`SELECT redeemed_count FROM coupons WHERE code = $1`, [code])).rows[0].redeemed_count).toBe(3);
    });
    it('rejects invalid, expired, percent>90 and not-applicable coupons', async () => {
      const admin = await makeUser('ADMIN');
      expect((await api().post('/api/v1/coupons').set(admin.auth).send({ code: 'HUGE95', type: 'PERCENT', value: 95 })).status).toBe(422);
      const s = await makeUser('SELLER'); const p = await makeProduct(s, 10, 3000);
      const c = await makeUser('CUSTOMER'); await addToCart(c, p.variantId);
      expect((await checkout(c, randomUUID(), { couponCode: 'NOPE1234' })).body.error.code).toBe('COUPON_INVALID');
      const code = `OLD${Date.now().toString().slice(-6)}`;
      await query(`INSERT INTO coupons(code, type, value, starts_at, ends_at) VALUES ($1,'FIXED',100, now() - interval '2 days', now() - interval '1 day')`, [code]);
      expect((await checkout(c, randomUUID(), { couponCode: code })).body.error.code).toBe('COUPON_EXPIRED');
      // A seller-scoped coupon from another seller does not apply.
      const other = await makeUser('SELLER');
      const sc = `SELL${Date.now().toString().slice(-6)}`;
      await api().post('/api/v1/coupons').set(other.auth).send({ code: sc, type: 'FIXED', value: 500 });
      expect((await checkout(c, randomUUID(), { couponCode: sc })).body.error.code).toBe('COUPON_NOT_APPLICABLE');
    });
  });

  it('quote endpoint previews totals without reserving stock', async () => {
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 10, 6000);
    const c = await makeUser('CUSTOMER'); await addToCart(c, p.variantId);
    const q = await api().post('/api/v1/cart/quote').set(c.auth).send({ country: 'IN' });
    expect(q.body.data).toMatchObject({ subtotalMinor: 6000, shippingMinor: 0, taxMinor: 1080, totalMinor: 7080 });
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 10, reserved: 0 });
  });
});
