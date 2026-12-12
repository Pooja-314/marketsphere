import { Router, type Request } from 'express';
import { z } from 'zod';
import { checkoutSchema, paginationSchema, ORDER_STATUSES } from '@marketsphere/shared';
import { pool, query, tx } from '../lib/db.js';
import { ah, ok, pageMeta } from '../lib/http.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { validate } from '../middleware/validate.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { idempotencyKey } from '../middleware/idempotency.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { audit } from '../lib/audit.js';
import { checkout, ensurePaymentIntent, cancelUnpaid, transition } from '../services/orders.js';
import { createShipment } from '../services/shipping.js';
import { returnEligibility } from '../services/returns.js';
import { paymentProvider } from '../adapters/payment.js';
import { shippingProvider } from '../adapters/shipping.js';
import { handlePaymentWebhook, handleShippingWebhook } from './webhooks.js';

export const ordersRouter = Router();
const STAFF = ['SUPPORT', 'ADMIN', 'WAREHOUSE'];

/** Resource-level authorization for orders. Unauthorized callers get 404 (no existence oracle). */
export async function loadOrderFor(req: Request, orderId: string) {
  const r = await query(`SELECT o.*, u.email AS customer_email, u.full_name AS customer_name FROM orders o JOIN users u ON u.id = o.customer_id WHERE o.id = $1`, [orderId]);
  const o = r.rows[0];
  if (!o) throw notFound('Order');
  const u = req.user!;
  if (STAFF.includes(u.role) || o.customer_id === u.id) return { order: o, sellerScope: null as string | null };
  if (u.role === 'SELLER' && u.sellerId) {
    const has = await query(`SELECT 1 FROM order_items WHERE order_id = $1 AND seller_id = $2 LIMIT 1`, [orderId, u.sellerId]);
    if (has.rowCount) return { order: o, sellerScope: u.sellerId };
  }
  throw notFound('Order');
}

async function orderDetail(req: Request, id: string) {
  const { order, sellerScope } = await loadOrderFor(req, id);
  const [items, history, shipments, payments, refunds, returns] = await Promise.all([
    query(`SELECT oi.*, (SELECT url FROM product_images WHERE product_id = oi.product_id ORDER BY position LIMIT 1) AS image_url
           FROM order_items oi WHERE oi.order_id = $1 AND ($2::uuid IS NULL OR oi.seller_id = $2) ORDER BY oi.sku`, [id, sellerScope]),
    query(`SELECT from_status, to_status, note, created_at FROM order_status_history WHERE order_id = $1 ORDER BY id`, [id]),
    query(`SELECT s.id, s.carrier, s.tracking_number, s.status, s.created_at, (SELECT json_agg(json_build_object('orderItemId', order_item_id, 'quantity', quantity)) FROM shipment_items WHERE shipment_id = s.id) AS items
           FROM shipments s WHERE s.order_id = $1 ORDER BY s.created_at`, [id]),
    sellerScope ? Promise.resolve({ rows: [] }) : query(`SELECT id, provider, provider_payment_id, amount_minor, status, refunded_minor, created_at FROM payments WHERE order_id = $1 ORDER BY created_at`, [id]),
    sellerScope ? Promise.resolve({ rows: [] }) : query(`SELECT id, amount_minor, status, reason, created_at FROM refunds WHERE order_id = $1 ORDER BY created_at`, [id]),
    query(`SELECT id, status, reason, created_at FROM returns WHERE order_id = $1 ORDER BY created_at`, [id])
  ]);
  const base = { id: order.id, orderNumber: order.order_number, status: order.status, currency: order.currency, createdAt: order.created_at, paidAt: order.paid_at,
    reservationExpiresAt: order.reservation_expires_at, items: items.rows, history: history.rows, shipments: shipments.rows, returns: returns.rows };
  if (sellerScope) return { ...base, sellerView: true }; // sellers never see customer PII or other sellers' lines/totals
  return { ...base, subtotalMinor: order.subtotal_minor, discountMinor: order.discount_minor, shippingMinor: order.shipping_minor, taxMinor: order.tax_minor,
    totalMinor: order.total_minor, refundedMinor: order.refunded_minor, shippingAddress: order.shipping_address,
    customer: { id: order.customer_id, name: order.customer_name, email: req.user!.role === 'WAREHOUSE' ? undefined : order.customer_email },
    payments: payments.rows, refunds: refunds.rows };
}

ordersRouter.post('/orders', authenticate, requirePermission('order:place'), rateLimit({ name: 'checkout', windowSec: 60, max: 20 }), validate(checkoutSchema), ah(async (req, res) => {
  const key = idempotencyKey(req);
  const { orderId, replayed } = await checkout(req.user!.id, req.body, key);
  const payment = await ensurePaymentIntent(orderId).catch(() => null);
  const detail = await orderDetail(req, orderId);
  ok(res, { ...detail, payment: payment && { id: payment.id, providerPaymentId: payment.provider_payment_id, status: payment.status, sandbox: paymentProvider.isSandbox } }, replayed ? 200 : 201);
}));

const listQuery = paginationSchema.extend({ status: z.enum(ORDER_STATUSES).optional(), q: z.string().trim().max(60).optional() });
ordersRouter.get('/orders', authenticate, validate(listQuery, 'query'), ah(async (req, res) => {
  const { page, pageSize, status, q } = req.query as any;
  const u = req.user!;
  const params: unknown[] = [status ?? null, q ?? null];
  let scope = '';
  if (u.role === 'CUSTOMER') { params.push(u.id); scope = `AND o.customer_id = $${params.length}`; }
  else if (u.role === 'SELLER') { params.push(u.sellerId); scope = `AND EXISTS (SELECT 1 FROM order_items x WHERE x.order_id = o.id AND x.seller_id = $${params.length})`; }
  else if (!STAFF.includes(u.role)) throw forbidden();
  const where = `WHERE ($1::text IS NULL OR o.status = $1) AND ($2::text IS NULL OR o.order_number ILIKE '%' || $2 || '%') ${scope}`;
  const total = (await query(`SELECT count(*)::int n FROM orders o ${where}`, params)).rows[0].n;
  const sellerParam = u.role === 'SELLER' ? `$${params.length}` : 'NULL';
  params.push(pageSize, (page - 1) * pageSize);
  const r = await query(`SELECT o.id, o.order_number, o.status, o.created_at, o.paid_at,
      ${u.role === 'SELLER' ? `(SELECT sum(line_total_minor) FROM order_items WHERE order_id = o.id AND seller_id = ${sellerParam})::bigint` : 'o.total_minor'} AS total_minor,
      (SELECT sum(quantity) FROM order_items WHERE order_id = o.id AND (${sellerParam}::uuid IS NULL OR seller_id = ${sellerParam}::uuid))::int AS item_count
    FROM orders o ${where} ORDER BY o.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
  ok(res, r.rows, 200, pageMeta(page, pageSize, total));
}));

ordersRouter.get('/orders/:id', authenticate, ah(async (req, res) => ok(res, await orderDetail(req, req.params.id))));

ordersRouter.post('/orders/:id/pay', authenticate, requirePermission('order:place'), ah(async (req, res) => {
  const { order } = await loadOrderFor(req, req.params.id);
  if (order.customer_id !== req.user!.id) throw notFound('Order');
  const p = await ensurePaymentIntent(order.id);
  ok(res, { id: p.id, providerPaymentId: p.provider_payment_id, status: p.status, amountMinor: p.amount_minor, sandbox: paymentProvider.isSandbox });
}));

ordersRouter.post('/orders/:id/cancel', authenticate, ah(async (req, res) => {
  const { order } = await loadOrderFor(req, req.params.id);
  const isOwner = order.customer_id === req.user!.id;
  if (!isOwner && !['SUPPORT', 'ADMIN'].includes(req.user!.role)) throw notFound('Order');
  if (order.status !== 'PENDING_PAYMENT') throw conflict('NOT_CANCELLABLE', 'Only unpaid orders can be cancelled; paid orders are refunded via support');
  await tx(async (c) => { await cancelUnpaid(c, order.id, req.user!.id, 'CANCELLED'); await audit(c, req, 'order.cancel', 'order', order.id); });
  ok(res, await orderDetail(req, order.id));
}));

ordersRouter.get('/orders/:id/return-eligibility', authenticate, ah(async (req, res) => {
  await loadOrderFor(req, req.params.id);
  const { customerId: _c, ...el } = await returnEligibility(req.params.id);
  ok(res, el);
}));

ordersRouter.patch('/orders/:id/status', authenticate, requirePermission('order:fulfil'), validate(z.object({ status: z.enum(['PROCESSING']), note: z.string().max(300).optional() })), ah(async (req, res) => {
  await tx(async (c) => { await transition(c, req.params.id, req.body.status, req.user!.id, req.body.note); await audit(c, req, 'order.status', 'order', req.params.id, req.body); });
  ok(res, await orderDetail(req, req.params.id));
}));

ordersRouter.post('/orders/:id/shipments', authenticate, requirePermission('order:fulfil'),
  validate(z.object({ items: z.array(z.object({ orderItemId: z.string().uuid(), quantity: z.number().int().min(1) })).min(1) })), ah(async (req, res) => {
    const key = idempotencyKey(req);
    const out = await createShipment(req.params.id, req.body.items, req.user!.id, key);
    if (!out.replayed) await audit(pool, req, 'shipment.create', 'shipment', out.shipment.id, { orderId: req.params.id });
    ok(res, out.shipment, out.replayed ? 200 : 201);
  }));

// ---------- Sandbox simulators (clearly labelled; disabled in production) ----------
const sandboxGuard = ah(async (_req, _res, next) => { if (process.env.NODE_ENV === 'production' && process.env.SANDBOX_TOOLS !== 'true') throw notFound(); next(); });

ordersRouter.post('/payments/sandbox/confirm', sandboxGuard, authenticate, validate(z.object({ orderId: z.string().uuid(), outcome: z.enum(['success', 'decline']) })), ah(async (req, res) => {
  const { order } = await loadOrderFor(req, req.body.orderId);
  if (order.customer_id !== req.user!.id) throw notFound('Order');
  const p = await ensurePaymentIntent(order.id);
  const { raw, signature } = paymentProvider.buildEvent(req.body.outcome === 'success' ? 'payment.succeeded' : 'payment.failed',
    { paymentId: p.provider_payment_id, amountMinor: p.amount_minor, currency: p.currency, failureReason: req.body.outcome === 'decline' ? 'card_declined' : undefined });
  // Goes through the exact same verify+process path as a real provider webhook.
  const result = await handlePaymentWebhook('sandbox', Buffer.from(raw), signature);
  ok(res, { result, order: await orderDetail(req, order.id) });
}));

ordersRouter.post('/shipments/sandbox/:trackingNumber/events', sandboxGuard, authenticate, requirePermission('order:fulfil'),
  validate(z.object({ status: z.enum(['IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'EXCEPTION']) })), ah(async (req, res) => {
    const { raw, signature } = shippingProvider.buildEvent(req.params.trackingNumber, req.body.status);
    ok(res, await handleShippingWebhook('sandbox', Buffer.from(raw), signature));
  }));
