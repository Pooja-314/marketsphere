import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { api, makeUser, makeProduct, addToCart, checkout, paymentWebhook, sendPaymentWebhook } from './helpers.js';
import { shippingProvider } from '../src/adapters/shipping.js';
import { query } from '../src/lib/db.js';

const shipEvent = (tn: string, status: string, id?: string) => {
  const ev = shippingProvider.buildEvent(tn, status, id);
  return api().post('/api/v1/webhooks/shipping/sandbox').set('Content-Type', 'application/json').set('MS-Signature', ev.signature).send(ev.raw);
};

describe('fulfilment, partial shipments and carrier callbacks', () => {
  it('ships partially, blocks over-fulfilment, dedupes and orders carrier events', async () => {
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 10);
    const c = await makeUser('CUSTOMER'); const wh = await makeUser('WAREHOUSE');
    await addToCart(c, p.variantId, 3);
    const o = (await checkout(c)).body.data;
    // Cannot ship before payment.
    expect((await api().post(`/api/v1/orders/${o.id}/shipments`).set(wh.auth).set('Idempotency-Key', randomUUID()).send({ items: [{ orderItemId: o.items[0].id, quantity: 1 }] })).body.error.code).toBe('ORDER_NOT_FULFILLABLE');
    const ev = await paymentWebhook(o.id); await sendPaymentWebhook(ev.raw, ev.signature);
    const key = randomUUID();
    const s1 = await api().post(`/api/v1/orders/${o.id}/shipments`).set(wh.auth).set('Idempotency-Key', key).send({ items: [{ orderItemId: o.items[0].id, quantity: 2 }] });
    expect(s1.status).toBe(201);
    expect((await api().post(`/api/v1/orders/${o.id}/shipments`).set(wh.auth).set('Idempotency-Key', key).send({ items: [{ orderItemId: o.items[0].id, quantity: 2 }] })).status).toBe(200);
    expect((await api().get(`/api/v1/orders/${o.id}`).set(c.auth)).body.data.status).toBe('PARTIALLY_SHIPPED');
    expect((await api().post(`/api/v1/orders/${o.id}/shipments`).set(wh.auth).set('Idempotency-Key', randomUUID()).send({ items: [{ orderItemId: o.items[0].id, quantity: 2 }] })).body.error.code).toBe('OVER_FULFILMENT');
    const s2 = await api().post(`/api/v1/orders/${o.id}/shipments`).set(wh.auth).set('Idempotency-Key', randomUUID()).send({ items: [{ orderItemId: o.items[0].id, quantity: 1 }] });
    expect((await api().get(`/api/v1/orders/${o.id}`).set(c.auth)).body.data.status).toBe('SHIPPED');

    const tn1 = s1.body.data.tracking_number, tn2 = s2.body.data.tracking_number;
    const d1 = await shipEvent(tn1, 'DELIVERED', 'evt-e1'); if (!d1.body.data) console.log(d1.status, d1.body);
    expect(d1.body.data.applied).toBe(true);
    expect((await shipEvent(tn1, 'DELIVERED', 'evt-e1')).body.data.duplicate).toBe(true);
    expect((await shipEvent(tn1, 'IN_TRANSIT', 'evt-late')).body.data.reason).toMatch(/stale/);
    expect((await api().get(`/api/v1/orders/${o.id}`).set(c.auth)).body.data.status).toBe('SHIPPED'); // second parcel still open
    await shipEvent(tn2, 'DELIVERED');
    expect((await api().get(`/api/v1/orders/${o.id}`).set(c.auth)).body.data.status).toBe('DELIVERED');
    expect((await query(`SELECT fulfilled_qty FROM order_items WHERE order_id = $1`, [o.id])).rows[0].fulfilled_qty).toBe(3);
  });

  it('rejects carrier callbacks with an invalid signature', async () => {
    const ev = shippingProvider.buildEvent('SBXFAKE', 'DELIVERED');
    expect((await api().post('/api/v1/webhooks/shipping/sandbox').set('Content-Type', 'application/json').set('MS-Signature', 't=1,v1=00').send(ev.raw)).status).toBe(400);
  });

  it('illegal order state transitions are refused (409)', async () => {
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 2);
    const c = await makeUser('CUSTOMER'); const wh = await makeUser('WAREHOUSE');
    await addToCart(c, p.variantId);
    const o = (await checkout(c)).body.data;
    const r = await api().patch(`/api/v1/orders/${o.id}/status`).set(wh.auth).send({ status: 'PROCESSING' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('INVALID_STATE_TRANSITION');
  });
});
