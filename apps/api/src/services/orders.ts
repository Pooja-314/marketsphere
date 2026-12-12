import type { PoolClient } from 'pg';
import { canTransition, type OrderStatus, type AddressInput } from '@marketsphere/shared';
import { config } from '../config.js';
import { pool, query, tx } from '../lib/db.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { emit, notify } from '../lib/outbox.js';
import { inc } from '../lib/metrics.js';
import { computeTotals, type CouponRule } from './pricing.js';
import { pickAndReserve, releaseReservations } from './inventory.js';
import { paymentProvider } from '../adapters/payment.js';

export async function transition(c: PoolClient, orderId: string, to: OrderStatus, actorId: string | null, note?: string) {
  const r = await query<{ status: OrderStatus }>(`SELECT status FROM orders WHERE id = $1 FOR UPDATE`, [orderId], c);
  if (!r.rows[0]) throw notFound('Order');
  const from = r.rows[0].status;
  if (from === to && to !== 'PARTIALLY_REFUNDED') return from;
  if (!canTransition(from, to)) throw conflict('INVALID_STATE_TRANSITION', `Order cannot move from ${from} to ${to}`, { from, to });
  await query(`UPDATE orders SET status = $2, paid_at = CASE WHEN $2 = 'PAID' THEN now() ELSE paid_at END WHERE id = $1`, [orderId, to], c);
  await query(`INSERT INTO order_status_history(order_id, from_status, to_status, actor_id, note) VALUES ($1,$2,$3,$4,$5)`, [orderId, from, to, actorId, note ?? null], c);
  return to;
}

interface CartLine { variant_id: string; quantity: number; sku: string; price_minor: number; product_id: string; title: string; seller_id: string; commission_bps: number; product_status: string; variant_active: boolean; seller_status: string }

async function loadCart(c: PoolClient, userId: string, lock: boolean) {
  const cart = await query<{ id: string }>(`SELECT id FROM carts WHERE user_id = $1 AND status = 'ACTIVE' ${lock ? 'FOR UPDATE' : ''}`, [userId], c);
  if (!cart.rows[0]) throw unprocessable('CART_EMPTY', 'Your cart is empty');
  const items = await query<CartLine>(`SELECT ci.variant_id, ci.quantity, v.sku, v.price_minor, v.is_active AS variant_active, p.id AS product_id, p.title,
      p.status AS product_status, s.id AS seller_id, s.commission_bps, s.status AS seller_status
    FROM cart_items ci JOIN product_variants v ON v.id = ci.variant_id JOIN products p ON p.id = v.product_id JOIN sellers s ON s.id = p.seller_id
    WHERE ci.cart_id = $1 ORDER BY ci.variant_id`, [cart.rows[0].id], c);
  if (items.rowCount === 0) throw unprocessable('CART_EMPTY', 'Your cart is empty');
  const unavailable = items.rows.filter((i) => i.product_status !== 'ACTIVE' || !i.variant_active || i.seller_status !== 'APPROVED');
  if (unavailable.length) throw unprocessable('ITEM_UNAVAILABLE', 'Some items are no longer available', unavailable.map((u) => ({ sku: u.sku })));
  return { cartId: cart.rows[0].id, items: items.rows };
}

/** Validates a coupon under row lock. Enforces window, min spend, global cap and per-user cap (anti-abuse). */
async function loadCoupon(c: PoolClient, code: string, userId: string, lock: boolean) {
  const r = await query(`SELECT * FROM coupons WHERE code = $1 ${lock ? 'FOR UPDATE' : ''}`, [code], c);
  const cp = r.rows[0];
  if (!cp || !cp.is_active) throw unprocessable('COUPON_INVALID', 'This coupon code is not valid');
  const now = new Date();
  if (new Date(cp.starts_at) > now || (cp.ends_at && new Date(cp.ends_at) < now)) throw unprocessable('COUPON_EXPIRED', 'This coupon is not active');
  if (cp.max_redemptions !== null && cp.redeemed_count >= cp.max_redemptions) throw unprocessable('COUPON_EXHAUSTED', 'This coupon has been fully redeemed');
  const used = await query<{ n: number }>(`SELECT count(*)::int AS n FROM coupon_redemptions WHERE coupon_id = $1 AND user_id = $2 AND status = 'APPLIED'`, [cp.id, userId], c);
  if (used.rows[0].n >= cp.per_user_limit) throw unprocessable('COUPON_LIMIT_REACHED', 'You have already used this coupon');
  return cp;
}

export async function quote(userId: string, country: string, couponCode?: string) {
  const c = await pool.connect();
  try {
    const { items } = await loadCart(c, userId, false);
    let rule: CouponRule | null = null;
    if (couponCode) {
      const cp = await loadCoupon(c, couponCode, userId, false);
      rule = { type: cp.type, value: cp.value, minSubtotalMinor: cp.min_subtotal_minor, sellerId: cp.seller_id };
      const sub = items.reduce((a, i) => a + i.price_minor * i.quantity, 0);
      if (sub < cp.min_subtotal_minor) throw unprocessable('COUPON_MIN_SUBTOTAL', `Spend at least ${(cp.min_subtotal_minor / 100).toFixed(2)} to use this coupon`);
    }
    const t = computeTotals(items.map((i) => ({ sellerId: i.seller_id, unitPriceMinor: i.price_minor, quantity: i.quantity })), country, rule);
    return { ...t, items: items.map((i, k) => ({ sku: i.sku, title: i.title, quantity: i.quantity, unitPriceMinor: i.price_minor, discountMinor: t.lineDiscounts[k] })) };
  } finally { c.release(); }
}

/**
 * Checkout = one transaction: lock cart -> price -> create order + items -> reserve stock -> redeem coupon -> convert cart.
 * Any OUT_OF_STOCK rolls back everything (no partial reservations). Idempotent per (customer, Idempotency-Key).
 */
export async function checkout(userId: string, input: { shippingAddress: AddressInput; couponCode?: string }, idemKey: string) {
  const existing = await query(`SELECT id FROM orders WHERE customer_id = $1 AND idempotency_key = $2`, [userId, idemKey]);
  if (existing.rows[0]) return { orderId: existing.rows[0].id as string, replayed: true };
  let orderId: string;
  try {
    orderId = await tx(async (c) => {
      const { cartId, items } = await loadCart(c, userId, true);
      let coupon: any = null, rule: CouponRule | null = null;
      if (input.couponCode) {
        coupon = await loadCoupon(c, input.couponCode, userId, true);
        rule = { type: coupon.type, value: coupon.value, minSubtotalMinor: coupon.min_subtotal_minor, sellerId: coupon.seller_id };
      }
      const t = computeTotals(items.map((i) => ({ sellerId: i.seller_id, unitPriceMinor: i.price_minor, quantity: i.quantity })), input.shippingAddress.country, rule);
      if (coupon && t.discountMinor === 0) throw unprocessable('COUPON_NOT_APPLICABLE', 'This coupon does not apply to the items in your cart');
      const expires = new Date(Date.now() + config.RESERVATION_TTL_SECONDS * 1000);
      const o = await query<{ id: string }>(`INSERT INTO orders(customer_id, subtotal_minor, discount_minor, shipping_minor, tax_minor, total_minor,
          shipping_address, coupon_id, idempotency_key, reservation_expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [userId, t.subtotalMinor, t.discountMinor, t.shippingMinor, t.taxMinor, t.totalMinor, input.shippingAddress, coupon?.id ?? null, idemKey, expires], c);
      const id = o.rows[0].id;
      await query(`INSERT INTO order_status_history(order_id, to_status, actor_id) VALUES ($1,'PENDING_PAYMENT',$2)`, [id, userId], c);
      for (const [k, it] of items.entries()) {
        const lineTotal = it.price_minor * it.quantity - t.lineDiscounts[k];
        // Reserve first (we need the warehouse), then insert the line + reservation row.
        const tmpItemId = (await query<{ id: string }>(`SELECT gen_random_uuid() AS id`, [], c)).rows[0].id;
        const warehouseId = await pickAndReserve(c, { orderItemId: tmpItemId, variantId: it.variant_id, quantity: it.quantity, sku: it.sku }, { orderId: id, actorId: userId });
        await query(`INSERT INTO order_items(id, order_id, variant_id, product_id, seller_id, warehouse_id, product_title, sku, unit_price_minor, quantity,
            discount_minor, line_total_minor, commission_bps) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [tmpItemId, id, it.variant_id, it.product_id, it.seller_id, warehouseId, it.title, it.sku, it.price_minor, it.quantity, t.lineDiscounts[k], lineTotal, it.commission_bps], c);
        await query(`INSERT INTO inventory_reservations(order_id, order_item_id, variant_id, warehouse_id, quantity, expires_at) VALUES ($1,$2,$3,$4,$5,$6)`,
          [id, tmpItemId, it.variant_id, warehouseId, it.quantity, expires], c);
      }
      if (coupon) {
        await query(`INSERT INTO coupon_redemptions(coupon_id, user_id, order_id, amount_minor) VALUES ($1,$2,$3,$4)`, [coupon.id, userId, id, t.discountMinor], c);
        await query(`UPDATE coupons SET redeemed_count = redeemed_count + 1 WHERE id = $1`, [coupon.id], c);
      }
      await query(`UPDATE carts SET status = 'CONVERTED' WHERE id = $1`, [cartId], c);
      await emit(c, 'order.created', { orderId: id }, `order.created:${id}`);
      return id;
    });
  } catch (err: any) {
    if (err?.code === '23505' && err?.constraint === 'orders_customer_id_idempotency_key_key') {
      const again = await query(`SELECT id FROM orders WHERE customer_id = $1 AND idempotency_key = $2`, [userId, idemKey]);
      return { orderId: again.rows[0].id as string, replayed: true };
    }
    throw err;
  }
  inc('ms_orders_created_total');
  await ensurePaymentIntent(orderId);
  return { orderId, replayed: false };
}

/** Create (or return the existing) payment intent. Provider call happens outside the DB transaction. */
export async function ensurePaymentIntent(orderId: string) {
  const o = await query(`SELECT id, total_minor, currency, status FROM orders WHERE id = $1`, [orderId]);
  if (!o.rows[0]) throw notFound('Order');
  const existing = await query(`SELECT * FROM payments WHERE order_id = $1 AND status IN ('REQUIRES_PAYMENT','SUCCEEDED') ORDER BY created_at DESC LIMIT 1`, [orderId]);
  if (existing.rows[0]) return existing.rows[0];
  if (o.rows[0].status !== 'PENDING_PAYMENT') throw conflict('ORDER_NOT_PAYABLE', 'This order is not awaiting payment');
  const intent = await paymentProvider.createIntent({ amountMinor: o.rows[0].total_minor, currency: o.rows[0].currency, orderId, idempotencyKey: `order:${orderId}` });
  const r = await query(`INSERT INTO payments(order_id, provider, provider_payment_id, amount_minor, currency, status) VALUES ($1,$2,$3,$4,$5,'REQUIRES_PAYMENT')
      ON CONFLICT (provider, provider_payment_id) DO UPDATE SET updated_at = now() RETURNING *`,
    [orderId, paymentProvider.name, intent.providerPaymentId, o.rows[0].total_minor, o.rows[0].currency]);
  return r.rows[0];
}

/** Cancel an unpaid order (customer/support) or expire it (worker). Releases stock and voids the coupon. */
export async function cancelUnpaid(c: PoolClient, orderId: string, actorId: string | null, reason: 'CANCELLED' | 'EXPIRED') {
  await transition(c, orderId, 'CANCELLED', actorId, reason === 'EXPIRED' ? 'Reservation expired before payment' : 'Cancelled before payment');
  await releaseReservations(c, orderId, reason === 'EXPIRED' ? 'EXPIRED' : 'RELEASED');
  const red = await query<{ coupon_id: string }>(`UPDATE coupon_redemptions SET status = 'VOIDED' WHERE order_id = $1 AND status = 'APPLIED' RETURNING coupon_id`, [orderId], c);
  if (red.rows[0]) await query(`UPDATE coupons SET redeemed_count = redeemed_count - 1 WHERE id = $1`, [red.rows[0].coupon_id], c);
  await query(`UPDATE payments SET status = 'CANCELLED' WHERE order_id = $1 AND status = 'REQUIRES_PAYMENT'`, [orderId], c);
}

/** Worker job: expire unpaid orders past their reservation TTL. SKIP LOCKED lets multiple workers run safely. */
export async function expireReservations(limit = 100) {
  return tx(async (c) => {
    const due = await query<{ id: string; customer_id: string; order_number: string }>(
      `SELECT id, customer_id, order_number FROM orders WHERE status = 'PENDING_PAYMENT' AND reservation_expires_at < now()
       ORDER BY reservation_expires_at LIMIT $1 FOR UPDATE SKIP LOCKED`, [limit], c);
    for (const o of due.rows) {
      await cancelUnpaid(c, o.id, null, 'EXPIRED');
      await notify(c, o.customer_id, 'order_expired', `Order ${o.order_number} expired`, 'Your reserved items were released because payment was not completed in time.', `order_expired:${o.id}`);
    }
    return due.rowCount ?? 0;
  });
}

/** Worker job: mark idle carts abandoned and queue a single reminder per cart. */
export async function abandonCarts(idleHours = 72) {
  return tx(async (c) => {
    const r = await query<{ id: string; user_id: string }>(`UPDATE carts SET status = 'ABANDONED' WHERE status = 'ACTIVE' AND updated_at < now() - make_interval(hours => $1)
      AND EXISTS (SELECT 1 FROM cart_items WHERE cart_id = carts.id) RETURNING id, user_id`, [idleHours], c);
    for (const cart of r.rows) await notify(c, cart.user_id, 'cart_abandoned', 'You left something in your cart', 'Your items are waiting — complete checkout before they sell out.', `cart_abandoned:${cart.id}`);
    return r.rowCount ?? 0;
  });
}
