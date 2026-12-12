import { describe, it, expect } from 'vitest';
import { api, makeUser, makeProduct, addToCart, checkout, paymentWebhook, sendPaymentWebhook, stockOf } from './helpers.js';
import { query } from '../src/lib/db.js';
import { sign } from '../src/adapters/signature.js';
import { expireReservations } from '../src/services/orders.js';

async function pendingOrder(stock = 5) {
  const seller = await makeUser('SELLER');
  const p = await makeProduct(seller, stock, 4000);
  const c = await makeUser('CUSTOMER');
  await addToCart(c, p.variantId, 2);
  const o = await checkout(c);
  expect(o.status).toBe(201);
  return { order: o.body.data, p, c };
}

describe('payment webhook idempotency (capstone)', () => {
  it('the same event delivered 6 times concurrently pays the order exactly once', async () => {
    const { order, p } = await pendingOrder();
    const ev = await paymentWebhook(order.id, 'payment.succeeded', `evt_dup_${order.id}`);
    const results = await Promise.all(Array.from({ length: 6 }, () => sendPaymentWebhook(ev.raw, ev.signature)));
    if (!results.every((r) => r.status === 200)) console.log(results.map((r) => [r.status, JSON.stringify(r.body)]));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => r.body.data.duplicate === false)).toHaveLength(1);
    const o = (await query(`SELECT status FROM orders WHERE id = $1`, [order.id])).rows[0];
    expect(o.status).toBe('PAID');
    const counts = (await query(`SELECT (SELECT count(*) FROM payment_events WHERE event_id = $2)::int ev,
      (SELECT count(*) FROM stock_ledger WHERE reference_id = $1::text AND movement = 'SALE')::int sales,
      (SELECT count(*) FROM commissions c JOIN order_items oi ON oi.id = c.order_item_id WHERE oi.order_id = $1::uuid)::int comm,
      (SELECT count(*) FROM order_status_history WHERE order_id = $1::uuid AND to_status = 'PAID')::int paid,
      (SELECT count(*) FROM outbox_events WHERE dedupe_key = 'order.paid:' || $1::text)::int fulfil`, [order.id, ev.event.id])).rows[0];
    expect(counts).toEqual({ ev: 1, sales: 1, comm: 1, paid: 1, fulfil: 1 });
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 3, reserved: 0 });
  });

  it('a re-emitted success with a NEW event id for an already-paid payment is a no-op', async () => {
    const { order, p } = await pendingOrder();
    const e1 = await paymentWebhook(order.id);
    await sendPaymentWebhook(e1.raw, e1.signature);
    const e2 = await paymentWebhook(order.id);
    const r = await sendPaymentWebhook(e2.raw, e2.signature);
    expect(r.body.data.duplicate).toBe(true);
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 3, reserved: 0 });
  });

  it('rejects bad signatures, stale timestamps (replay) and tampered bodies', async () => {
    const { order } = await pendingOrder();
    const ev = await paymentWebhook(order.id);
    expect((await sendPaymentWebhook(ev.raw, 't=1,v1=deadbeef')).status).toBe(400);
    const old = sign('whsec_test_0123456789abcdef', ev.raw, Math.floor(Date.now() / 1000) - 3600);
    expect((await sendPaymentWebhook(ev.raw, old)).body.error.code).toBe('INVALID_SIGNATURE');
    const tampered = ev.raw.replace(/"amountMinor":\d+/, '"amountMinor":1');
    expect((await sendPaymentWebhook(tampered, ev.signature)).status).toBe(400);
    expect((await api().post('/api/v1/webhooks/payments/sandbox').set('Content-Type', 'application/json').send(ev.raw)).status).toBe(400);
    expect((await query(`SELECT status FROM orders WHERE id = $1`, [order.id])).rows[0].status).toBe('PENDING_PAYMENT');
  });

  it('records but does not apply an event whose amount differs from the payment', async () => {
    const { order } = await pendingOrder();
    const p = (await query(`SELECT * FROM payments WHERE order_id = $1`, [order.id])).rows[0];
    const { paymentProvider } = await import('../src/adapters/payment.js');
    const ev = paymentProvider.buildEvent('payment.succeeded', { paymentId: p.provider_payment_id, amountMinor: p.amount_minor - 1, currency: p.currency });
    const r = await sendPaymentWebhook(ev.raw, ev.signature);
    expect(r.body.data.action).toBe('amount_mismatch');
    expect((await query(`SELECT status FROM orders WHERE id = $1`, [order.id])).rows[0].status).toBe('PENDING_PAYMENT');
  });

  it('a declined payment keeps the order payable; reservation stays until expiry', async () => {
    const { order, p } = await pendingOrder();
    const ev = await paymentWebhook(order.id, 'payment.failed');
    expect((await sendPaymentWebhook(ev.raw, ev.signature)).body.data.action).toBe('payment_failed');
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 5, reserved: 2 });
  });

  it('payment captured after the reservation expired => order stays cancelled and is auto-refunded once', async () => {
    const { order, p } = await pendingOrder();
    const ev = await paymentWebhook(order.id);
    await query(`UPDATE orders SET reservation_expires_at = now() - interval '1 minute' WHERE id = $1`, [order.id]);
    expect(await expireReservations()).toBeGreaterThanOrEqual(1);
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 5, reserved: 0 });
    const r = await sendPaymentWebhook(ev.raw, ev.signature);
    expect(r.body.data.action).toBe('auto_refund');
    await sendPaymentWebhook(ev.raw, ev.signature); // replay
    const refunds = (await query(`SELECT status, amount_minor FROM refunds WHERE order_id = $1`, [order.id])).rows;
    expect(refunds).toHaveLength(1);
    expect(refunds[0].status).toBe('SUCCEEDED');
    expect((await query(`SELECT status FROM orders WHERE id = $1`, [order.id])).rows[0].status).toBe('CANCELLED');
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 5, reserved: 0 }); // no stock deducted for a cancelled order
  });
});
