import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/app.js';
import { query, tx } from '../src/lib/db.js';
import { hashPassword } from '../src/lib/password.js';
import { signAccess } from '../src/lib/tokens.js';
import { adjustStock } from '../src/services/inventory.js';
import { paymentProvider } from '../src/adapters/payment.js';
import { shippingProvider } from '../src/adapters/shipping.js';
import type { Role } from '@marketsphere/shared';

export const app = createApp();
export const api = () => request(app);
let pwHash: string | null = null;
export const PASSWORD = 'CorrectHorse9battery';

export async function makeUser(role: Role = 'CUSTOMER', opts: { email?: string } = {}) {
  pwHash ??= await hashPassword(PASSWORD);
  const email = opts.email ?? `${role.toLowerCase()}-${randomUUID().slice(0, 8)}@test.dev`;
  const u = (await query(`INSERT INTO users(email, password_hash, full_name, role) VALUES ($1,$2,$3,$4) RETURNING id`, [email, pwHash, `Test ${role}`, role])).rows[0];
  let sellerId: string | null = null;
  if (role === 'SELLER') sellerId = (await query(`INSERT INTO sellers(user_id, business_name, slug) VALUES ($1,$2,$3) RETURNING id`, [u.id, `Shop ${email}`, `shop-${randomUUID().slice(0, 8)}`])).rows[0].id;
  const token = signAccess({ id: u.id, role, sellerId });
  return { id: u.id as string, email, role, sellerId, token, auth: { Authorization: `Bearer ${token}` } };
}

export async function makeProduct(seller: { sellerId: string | null }, stock: Record<string, number> | number, price = 2500, opts: { title?: string } = {}) {
  const wh = (await query(`SELECT id, code FROM warehouses ORDER BY code`)).rows;
  const cat = (await query(`SELECT id FROM categories WHERE slug = 'electronics'`)).rows[0].id;
  const sku = `T-${randomUUID().slice(0, 8).toUpperCase()}`;
  const p = (await query(`INSERT INTO products(seller_id, category_id, title, slug, description) VALUES ($1,$2,$3,$4,'test product') RETURNING id`,
    [seller.sellerId, cat, opts.title ?? `Product ${sku}`, sku.toLowerCase()])).rows[0];
  const v = (await query(`INSERT INTO product_variants(product_id, sku, name, price_minor) VALUES ($1,$2,'Default',$3) RETURNING id`, [p.id, sku, price])).rows[0];
  const per = typeof stock === 'number' ? { 'WH-A': stock } : stock;
  for (const w of wh) if (per[w.code]) await tx((c) => adjustStock(c, { variantId: v.id, warehouseId: w.id, delta: per[w.code], reason: 'RECEIPT', actorId: null as any, key: `t:${v.id}:${w.code}` }));
  return { productId: p.id as string, variantId: v.id as string, sku, warehouses: wh };
}

export const address = { fullName: 'Test Buyer', line1: '1 Test Street', city: 'Testville', state: 'TS', postalCode: '12345', country: 'US' };

export async function addToCart(user: { auth: Record<string, string> }, variantId: string, quantity = 1) {
  return api().post('/api/v1/cart/items').set(user.auth).send({ variantId, quantity });
}
export async function checkout(user: { auth: Record<string, string> }, key = randomUUID(), body: Record<string, unknown> = {}) {
  return api().post('/api/v1/orders').set(user.auth).set('Idempotency-Key', key).send({ shippingAddress: address, ...body });
}

/** Build a correctly signed provider webhook for a given order's payment. */
export async function paymentWebhook(orderId: string, type: 'payment.succeeded' | 'payment.failed' = 'payment.succeeded', eventId?: string) {
  const p = (await query(`SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1`, [orderId])).rows[0];
  return paymentProvider.buildEvent(type, { paymentId: p.provider_payment_id, amountMinor: p.amount_minor, currency: p.currency }, eventId);
}
export const sendPaymentWebhook = (raw: string, signature: string) =>
  api().post('/api/v1/webhooks/payments/sandbox').set('Content-Type', 'application/json').set('MS-Signature', signature).send(raw);

export async function paidOrder(customer: Awaited<ReturnType<typeof makeUser>>, variantId: string, qty = 1) {
  await addToCart(customer, variantId, qty);
  const o = await checkout(customer);
  if (o.status !== 201) throw new Error(`checkout failed ${o.status} ${JSON.stringify(o.body)}`);
  const ev = await paymentWebhook(o.body.data.id);
  const r = await sendPaymentWebhook(ev.raw, ev.signature);
  if (r.status !== 200) throw new Error('payment webhook failed');
  return o.body.data as { id: string; items: { id: string; quantity: number }[] };
}

export async function deliveredOrder(customer: Awaited<ReturnType<typeof makeUser>>, variantId: string, qty = 1) {
  const order = await paidOrder(customer, variantId, qty);
  const wh = await makeUser('WAREHOUSE');
  const s = await api().post(`/api/v1/orders/${order.id}/shipments`).set(wh.auth).set('Idempotency-Key', randomUUID())
    .send({ items: order.items.map((i) => ({ orderItemId: i.id, quantity: i.quantity })) });
  if (s.status !== 201) throw new Error(`ship failed ${JSON.stringify(s.body)}`);
  const ev = shippingProvider.buildEvent(s.body.data.tracking_number, 'DELIVERED');
  await api().post('/api/v1/webhooks/shipping/sandbox').set('Content-Type', 'application/json').set('MS-Signature', ev.signature).send(ev.raw);
  return { order, shipment: s.body.data, warehouse: wh };
}

export async function stockOf(variantId: string) {
  return (await query(`SELECT COALESCE(sum(on_hand),0)::int AS on_hand, COALESCE(sum(reserved),0)::int AS reserved FROM inventory WHERE variant_id = $1`, [variantId])).rows[0] as { on_hand: number; reserved: number };
}
