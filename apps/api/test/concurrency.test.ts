import { describe, it, expect } from 'vitest';
import { makeUser, makeProduct, addToCart, checkout, stockOf, paymentWebhook, sendPaymentWebhook } from './helpers.js';
import { reconcile } from '../src/services/reconciliation.js';
import { query } from '../src/lib/db.js';

/** CAPSTONE: N customers race for the last unit. Exactly one may reserve it. */
describe('inventory reservation under concurrency (capstone)', () => {
  it('only one of 10 simultaneous checkouts reserves the last item; stock never goes negative', async () => {
    const seller = await makeUser('SELLER');
    const p = await makeProduct(seller, 1);
    const buyers = await Promise.all(Array.from({ length: 10 }, () => makeUser('CUSTOMER')));
    for (const b of buyers) expect((await addToCart(b, p.variantId, 1)).status).toBe(201);

    const results = await Promise.all(buyers.map((b) => checkout(b)));
    const winners = results.filter((r) => r.status === 201);
    const losers = results.filter((r) => r.status !== 201);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(9);
    for (const l of losers) {
      expect(l.status).toBe(409);
      expect(l.body.error.code).toBe('OUT_OF_STOCK');
      expect(l.body.error.details).toMatchObject({ sku: p.sku, requested: 1, available: 0 });
    }
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 1, reserved: 1 });
    // Losers have no orders / reservations left behind.
    const orders = (await query(`SELECT count(*)::int n FROM order_items WHERE variant_id = $1`, [p.variantId])).rows[0].n;
    expect(orders).toBe(1);

    // Winner pays -> sale committed; 0 on hand, 0 reserved.
    const ev = await paymentWebhook(winners[0].body.data.id);
    expect((await sendPaymentWebhook(ev.raw, ev.signature)).status).toBe(200);
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 0, reserved: 0 });
    const rec = await reconcile();
    expect(rec.issues.invalidStockRows).toHaveLength(0);
    expect(rec.issues.reservedDrift).toHaveLength(0);
  });

  it('allocates across warehouses and never oversells total stock (3 units, 8 buyers x 1)', async () => {
    const seller = await makeUser('SELLER');
    const p = await makeProduct(seller, { 'WH-A': 2, 'WH-B': 1 });
    const buyers = await Promise.all(Array.from({ length: 8 }, () => makeUser('CUSTOMER')));
    for (const b of buyers) await addToCart(b, p.variantId, 1);
    const results = await Promise.all(buyers.map((b) => checkout(b)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 3, reserved: 3 });
  });

  it('multi-line carts locking items in opposite order do not deadlock and stay consistent', async () => {
    const seller = await makeUser('SELLER');
    const a = await makeProduct(seller, 5), b = await makeProduct(seller, 5);
    const buyers = await Promise.all(Array.from({ length: 6 }, () => makeUser('CUSTOMER')));
    for (const [i, u] of buyers.entries()) {
      // alternate insertion order; service sorts by variant_id before locking
      if (i % 2) { await addToCart(u, a.variantId, 1); await addToCart(u, b.variantId, 1); } else { await addToCart(u, b.variantId, 1); await addToCart(u, a.variantId, 1); }
    }
    const results = await Promise.all(buyers.map((u) => checkout(u)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(5);
    expect(results.filter((r) => r.status === 409)).toHaveLength(1);
    expect(await stockOf(a.variantId)).toEqual({ on_hand: 5, reserved: 5 });
    expect(await stockOf(b.variantId)).toEqual({ on_hand: 5, reserved: 5 });
  });

  it('database CHECK constraint is the last line of defence against negative stock', async () => {
    const seller = await makeUser('SELLER');
    const p = await makeProduct(seller, 1);
    await expect(query(`UPDATE inventory SET reserved = reserved + 5 WHERE variant_id = $1`, [p.variantId])).rejects.toMatchObject({ code: '23514' });
    await expect(query(`UPDATE inventory SET on_hand = -1 WHERE variant_id = $1`, [p.variantId])).rejects.toMatchObject({ code: '23514' });
  });
});
