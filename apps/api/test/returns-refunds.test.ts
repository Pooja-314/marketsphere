import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { api, makeUser, makeProduct, paidOrder, deliveredOrder, stockOf } from './helpers.js';
import { query } from '../src/lib/db.js';
import { paymentProvider } from '../src/adapters/payment.js';
import { issueRefund } from '../src/services/refunds.js';

describe('returns and refunds', () => {
  it('full flow: request -> approve -> receive (restock) -> refund; refund is never duplicated', async () => {
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 5, 3000);
    const c = await makeUser('CUSTOMER'); const sup = await makeUser('SUPPORT');
    const { order } = await deliveredOrder(c, p.variantId, 2);
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 3, reserved: 0 });
    const el = await api().get(`/api/v1/orders/${order.id}/return-eligibility`).set(c.auth);
    expect(el.body.data.eligible).toBe(true);
    const ret = await api().post('/api/v1/returns').set(c.auth).send({ orderId: order.id, items: [{ orderItemId: order.items[0].id, quantity: 1 }], reason: 'Arrived scratched' });
    expect(ret.status).toBe(201);
    const id = ret.body.data.id;
    expect((await api().post(`/api/v1/returns/${id}/refund`).set(sup.auth)).body.error.code).toBe('RETURN_NOT_APPROVED');
    expect((await api().patch(`/api/v1/returns/${id}`).set(sup.auth).send({ action: 'approve' })).status).toBe(200);
    expect((await api().patch(`/api/v1/returns/${id}`).set(sup.auth).send({ action: 'receive' })).status).toBe(200);
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 4, reserved: 0 });
    const refunds = await Promise.all([1, 2, 3].map(() => api().post(`/api/v1/returns/${id}/refund`).set(sup.auth)));
    expect(refunds.every((r) => [200, 201].includes(r.status))).toBe(true);
    const rows = (await query(`SELECT amount_minor, status FROM refunds WHERE order_id = $1`, [order.id])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount_minor: 3000, status: 'SUCCEEDED' });
    const o = (await query(`SELECT status, refunded_minor FROM orders WHERE id = $1`, [order.id])).rows[0];
    expect(o).toMatchObject({ status: 'PARTIALLY_REFUNDED', refunded_minor: 3000 });
    // Cannot return the already-returned unit again.
    const again = await api().post('/api/v1/returns').set(c.auth).send({ orderId: order.id, items: [{ orderItemId: order.items[0].id, quantity: 2 }], reason: 'Second try' });
    expect(again.body.error.code).toBe('RETURN_QTY_EXCEEDED');
  });

  it('returns are rejected before delivery, after the window, and for other customers orders', async () => {
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 5);
    const c = await makeUser('CUSTOMER'), other = await makeUser('CUSTOMER');
    const order = await paidOrder(c, p.variantId);
    const body = { orderId: order.id, items: [{ orderItemId: order.items[0].id, quantity: 1 }], reason: 'Changed my mind' };
    expect((await api().post('/api/v1/returns').set(c.auth).send(body)).body.error.code).toBe('RETURN_NOT_ELIGIBLE');
    expect((await api().post('/api/v1/returns').set(other.auth).send(body)).status).toBe(404);
    const d = await deliveredOrder(c, p.variantId);
    await query(`UPDATE order_status_history SET created_at = now() - interval '40 days' WHERE order_id = $1 AND to_status = 'DELIVERED'`, [d.order.id]);
    const late = await api().post('/api/v1/returns').set(c.auth).send({ ...body, orderId: d.order.id, items: [{ orderItemId: d.order.items[0].id, quantity: 1 }] });
    expect(late.body.error.details.reasons[0]).toMatch(/window/);
  });

  it('goodwill refunds: idempotent by key, concurrency-safe, and racing requests cannot exceed the 15% limit', async () => {
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 5, 10000);
    const c = await makeUser('CUSTOMER'); const sup = await makeUser('SUPPORT');
    const order = await paidOrder(c, p.variantId);
    const total = (await query(`SELECT total_minor FROM orders WHERE id = $1`, [order.id])).rows[0].total_minor;
    const key = randomUUID();
    const same = await Promise.all([1, 2, 3, 4].map(() => api().post('/api/v1/refunds').set(sup.auth).set('Idempotency-Key', key).send({ orderId: order.id, amountMinor: 500, reason: 'Goodwill credit' })));
    expect(new Set(same.map((r) => r.body.data.id)).size).toBe(1);
    const rest = Math.floor(total * 15 / 100) - 500;
    const race = await Promise.all([1, 2, 3].map(() => api().post('/api/v1/refunds').set(sup.auth).set('Idempotency-Key', randomUUID()).send({ orderId: order.id, amountMinor: rest, reason: 'Race refund' })));
    expect(race.filter((r) => r.status === 201)).toHaveLength(1);
    expect(race.filter((r) => r.status === 409).every((r) => r.body.error.code === 'GOODWILL_LIMIT_EXCEEDED')).toBe(true);
    const o = (await query(`SELECT status, refunded_minor FROM orders WHERE id = $1`, [order.id])).rows[0];
    expect(o).toEqual({ status: 'PARTIALLY_REFUNDED', refunded_minor: rest + 500 });
  });

  it('different keys racing for more than the balance can never refund more than was captured', async () => {
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 5, 10000); const c = await makeUser('CUSTOMER');
    const order = await paidOrder(c, p.variantId);
    const total = (await query(`SELECT total_minor FROM orders WHERE id = $1`, [order.id])).rows[0].total_minor;
    const issue = (amountMinor: number) => issueRefund({ orderId: order.id, amountMinor, reason: 'System race', actorId: null, idempotencyKey: randomUUID() });
    await issue(1000);
    const race = await Promise.allSettled([1, 2, 3].map(() => issue(total - 1000)));
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(race.filter((r) => r.status === 'rejected').every((r: any) => r.reason.code === 'REFUND_EXCEEDS_BALANCE')).toBe(true);
    const o = (await query(`SELECT status, refunded_minor, total_minor FROM orders WHERE id = $1`, [order.id])).rows[0];
    expect(o.refunded_minor).toBe(o.total_minor);
    expect(o.status).toBe('REFUNDED');
  });

  it('provider refund failure releases the reserved balance and reports a safe error', async () => {
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 5, 5000);
    const c = await makeUser('CUSTOMER'); const sup = await makeUser('SUPPORT');
    const order = await paidOrder(c, p.variantId);
    paymentProvider.failNextRefund = true;
    const r = await api().post('/api/v1/refunds').set(sup.auth).set('Idempotency-Key', randomUUID()).send({ orderId: order.id, amountMinor: 500, reason: 'Will fail' });
    expect(r.status).toBe(502);
    expect(r.body.error.code).toBe('REFUND_PROVIDER_FAILED');
    expect((await query(`SELECT refunded_minor FROM payments WHERE order_id = $1`, [order.id])).rows[0].refunded_minor).toBe(0);
  });
});
