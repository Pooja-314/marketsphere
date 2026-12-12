import { describe, it, expect } from 'vitest';
import { api, makeUser, makeProduct, deliveredOrder, paidOrder } from './helpers.js';
import { query } from '../src/lib/db.js';

describe('commissions, settlements and reviews', () => {
  it('commission per line uses the seller rate; settlement run is idempotent per period', async () => {
    const s = await makeUser('SELLER'); const admin = await makeUser('ADMIN');
    await query(`UPDATE sellers SET commission_bps = 1250 WHERE id = $1`, [s.sellerId]);
    const p = await makeProduct(s, 10, 999);
    const c = await makeUser('CUSTOMER');
    await paidOrder(c, p.variantId);
    const cm = (await query(`SELECT * FROM commissions WHERE seller_id = $1`, [s.sellerId])).rows;
    expect(cm).toHaveLength(1);
    expect(cm[0]).toMatchObject({ gross_minor: 999, commission_minor: 125, net_minor: 874 });
    const today = new Date().toISOString().slice(0, 10);
    const r1 = await api().post('/api/v1/admin/settlements/run').set(admin.auth).send({ periodStart: today, periodEnd: today });
    expect(r1.status).toBe(201);
    const mine = r1.body.data.settlements.find((x: any) => x.seller_id === s.sellerId);
    expect(mine).toMatchObject({ gross_minor: 999, commission_minor: 125, net_minor: 874 });
    const r2 = await api().post('/api/v1/admin/settlements/run').set(admin.auth).send({ periodStart: today, periodEnd: today });
    expect(r2.body.data.created).toBe(0);
    expect((await query(`SELECT count(*)::int n FROM settlements WHERE seller_id = $1`, [s.sellerId])).rows[0].n).toBe(1);
    const seller = await api().get('/api/v1/seller/settlements').set(s.auth);
    expect(seller.body.data).toHaveLength(1);
    const otherSeller = await makeUser('SELLER');
    expect((await api().get('/api/v1/seller/settlements').set(otherSeller.auth)).body.data).toHaveLength(0);
    expect((await api().post('/api/v1/admin/settlements/run').set(admin.auth).send({ periodStart: today, periodEnd: '2000-01-01' })).body.error.code).toBe('INVALID_PERIOD');
  });

  it('only verified buyers of delivered orders can review, once; rating aggregates update', async () => {
    const s = await makeUser('SELLER'); const p = await makeProduct(s, 10);
    const buyer = await makeUser('CUSTOMER'), stranger = await makeUser('CUSTOMER');
    const body = { productId: p.productId, rating: 4, title: 'Lovely', body: 'Great quality' };
    expect((await api().post('/api/v1/reviews').set(stranger.auth).send(body)).body.error.code).toBe('NOT_VERIFIED_PURCHASE');
    await deliveredOrder(buyer, p.variantId);
    expect((await api().post('/api/v1/reviews').set(buyer.auth).send(body)).status).toBe(201);
    expect((await api().post('/api/v1/reviews').set(buyer.auth).send(body)).body.error.code).toBe('ALREADY_REVIEWED');
    expect((await api().post('/api/v1/reviews').set(buyer.auth).send({ ...body, rating: 9 })).status).toBe(422);
    const prod = (await query(`SELECT rating_avg, rating_count FROM products WHERE id = $1`, [p.productId])).rows[0];
    expect(prod).toMatchObject({ rating_avg: 4, rating_count: 1 });
  });
});
