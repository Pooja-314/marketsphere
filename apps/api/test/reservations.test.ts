import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { api, makeUser, makeProduct, addToCart, checkout, stockOf } from './helpers.js';
import { query } from '../src/lib/db.js';
import { expireReservations, abandonCarts } from '../src/services/orders.js';
import { reconcile, repairReserved } from '../src/services/reconciliation.js';

describe('reservation lifecycle and stock movements', () => {
  it('expired reservations are released exactly once and the order is cancelled', async () => {
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 4);
    const c = await makeUser('CUSTOMER'); await addToCart(c, p.variantId, 3);
    const o = (await checkout(c)).body.data;
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 4, reserved: 3 });
    await query(`UPDATE orders SET reservation_expires_at = now() - interval '1 second' WHERE id = $1`, [o.id]);
    await Promise.all([expireReservations(), expireReservations(), expireReservations()]); // concurrent workers
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 4, reserved: 0 });
    const rows = (await query(`SELECT status FROM inventory_reservations WHERE order_id = $1`, [o.id])).rows;
    expect(rows.every((r) => r.status === 'EXPIRED')).toBe(true);
    expect((await query(`SELECT count(*)::int n FROM stock_ledger WHERE reference_id = $1 AND movement = 'RELEASE'`, [o.id])).rows[0].n).toBe(1);
    expect((await api().get(`/api/v1/orders/${o.id}`).set(c.auth)).body.data.status).toBe('CANCELLED');
  });

  it('manual adjustments are idempotent by key and cannot drop stock below reserved units', async () => {
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 5);
    const wh = await makeUser('WAREHOUSE');
    const c = await makeUser('CUSTOMER'); await addToCart(c, p.variantId, 4); await checkout(c);
    const body = { variantId: p.variantId, warehouseId: p.warehouses[0].id, delta: -3, reason: 'DAMAGE' };
    const r = await api().post('/api/v1/inventory/adjustments').set(wh.auth).set('Idempotency-Key', randomUUID()).send(body);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('INSUFFICIENT_STOCK');
    const key = randomUUID();
    const add = { ...body, delta: 10, reason: 'RECEIPT' };
    expect((await api().post('/api/v1/inventory/adjustments').set(wh.auth).set('Idempotency-Key', key).send(add)).status).toBe(201);
    expect((await api().post('/api/v1/inventory/adjustments').set(wh.auth).set('Idempotency-Key', key).send(add)).status).toBe(200);
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 15, reserved: 4 });
    expect((await api().post('/api/v1/inventory/adjustments').set(wh.auth).set('Idempotency-Key', randomUUID()).send({ ...body, delta: 0 })).status).toBe(422);
  });

  it('reconciliation detects injected drift and the controlled repair fixes it', async () => {
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 6);
    await query(`UPDATE inventory SET reserved = 2 WHERE variant_id = $1`, [p.variantId]); // simulate a buggy writer
    const before = await reconcile();
    expect(before.issues.reservedDrift.some((d: any) => d.variant_id === p.variantId)).toBe(true);
    const fixed = await repairReserved();
    expect(fixed.repaired.some((r: any) => r.variant_id === p.variantId)).toBe(true);
    expect((await reconcile()).issues.reservedDrift.some((d: any) => d.variant_id === p.variantId)).toBe(false);
  });

  it('abandoned carts are flagged once and revived when the customer returns', async () => {
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 5);
    const c = await makeUser('CUSTOMER'); await addToCart(c, p.variantId, 1);
    await query(`UPDATE carts SET updated_at = now() - interval '4 days' WHERE user_id = $1`, [c.id]);
    expect(await abandonCarts(72)).toBeGreaterThanOrEqual(1);
    expect(await abandonCarts(72)).toBe(0);
    expect((await query(`SELECT count(*)::int n FROM notifications WHERE user_id = $1 AND template = 'cart_abandoned'`, [c.id])).rows[0].n).toBe(1);
    const cart = await api().get('/api/v1/cart').set(c.auth);
    expect(cart.body.data.itemCount).toBe(0); // abandoned cart isn't "active" until touched
    await addToCart(c, p.variantId, 1);
    expect((await api().get('/api/v1/cart').set(c.auth)).body.data.itemCount).toBe(2); // revived with previous item
  });
});
