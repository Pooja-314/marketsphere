import { query, tx } from '../lib/db.js';
import { emit, notify } from '../lib/outbox.js';
import { inc } from '../lib/metrics.js';
import { logger } from '../lib/logger.js';
import { audit } from '../lib/audit.js';
import type { PaymentEvent } from '../adapters/payment.js';
import { commitReservations } from './inventory.js';
import { transition } from './orders.js';
import { commission } from './pricing.js';
import { issueRefund, settle } from './refunds.js';

/**
 * Exactly-once webhook processing:
 *  1. INSERT into payment_events with UNIQUE(provider, event_id) — a replayed event inserts nothing -> duplicate, 200 OK.
 *  2. Lock payment then order (fixed order) and re-check state — a *different* event id for an already-succeeded
 *     payment is also a no-op (protects against providers that re-emit with new ids).
 *  3. All side effects (stock commit, commissions, notifications via outbox) happen in the same transaction.
 */
export async function processPaymentEvent(provider: string, ev: PaymentEvent) {
  const result = await tx(async (c) => {
    const ins = await query(`INSERT INTO payment_events(provider, event_id, type, provider_payment_id, payload) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (provider, event_id) DO NOTHING RETURNING id`, [provider, ev.id, ev.type, ev.data.paymentId, ev], c);
    if (ins.rowCount === 0) return { duplicate: true, action: 'none' };
    const markEvent = (status: string, error?: string) =>
      query(`UPDATE payment_events SET status = $3, error = $4 WHERE provider = $1 AND event_id = $2`, [provider, ev.id, status, error ?? null], c);

    if (ev.type === 'refund.succeeded') { // late confirmation of a refund the provider first reported as pending
      const r = await query(`SELECT r.id FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.provider = $1 AND p.provider_payment_id = $2
          AND r.provider_refund_id = $3 AND r.amount_minor = $4 AND r.currency = $5`, [provider, ev.data.paymentId, ev.data.refundId ?? null, ev.data.amountMinor, ev.data.currency], c);
      if (!r.rows[0]) { await markEvent('IGNORED', 'no matching refund'); return { duplicate: false, action: 'ignored' }; }
      await settle(c, r.rows[0].id, { providerRefundId: ev.data.refundId!, status: 'SUCCEEDED' }, null);
      await markEvent('PROCESSED');
      return { duplicate: false, action: 'refund_confirmed' };
    }

    const p = await query(`SELECT * FROM payments WHERE provider = $1 AND provider_payment_id = $2 FOR UPDATE`, [provider, ev.data.paymentId], c);
    const pay = p.rows[0];
    if (!pay) { await markEvent('FAILED', 'unknown payment'); return { duplicate: false, action: 'unknown_payment' }; }
    if (ev.data.amountMinor !== pay.amount_minor || ev.data.currency !== pay.currency) {
      await markEvent('FAILED', 'amount/currency mismatch');
      await audit(c, null, 'payment.amount_mismatch', 'payment', pay.id, { expected: pay.amount_minor, got: ev.data.amountMinor });
      return { duplicate: false, action: 'amount_mismatch' };
    }
    const o = await query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [pay.order_id], c);
    const order = o.rows[0];

    if (ev.type === 'payment.failed') {
      if (pay.status === 'REQUIRES_PAYMENT') await query(`UPDATE payments SET status = 'FAILED', failure_reason = $2 WHERE id = $1`, [pay.id, ev.data.failureReason ?? 'declined'], c);
      await markEvent('PROCESSED');
      return { duplicate: false, action: 'payment_failed' };
    }
    // payment.succeeded
    if (pay.status === 'SUCCEEDED') { await markEvent('IGNORED', 'payment already succeeded'); return { duplicate: true, action: 'none' }; }
    await query(`UPDATE payments SET status = 'SUCCEEDED' WHERE id = $1`, [pay.id], c);

    if (order.status !== 'PENDING_PAYMENT') {
      // Money captured for an order that already expired/cancelled: payment/order mismatch -> automatic full refund.
      await markEvent('PROCESSED', `order in ${order.status}; auto-refund scheduled`);
      await audit(c, null, 'payment.captured_for_closed_order', 'order', order.id, { status: order.status });
      await emit(c, 'payment.auto_refund', { orderId: order.id, paymentId: pay.id }, `auto_refund:${pay.id}`);
      inc('ms_payment_order_mismatch_total');
      return { duplicate: false, action: 'auto_refund', orderId: order.id, paymentId: pay.id };
    }
    await commitReservations(c, order.id);
    await transition(c, order.id, 'PAID', null, `payment ${pay.provider_payment_id}`);
    const items = await query(`SELECT id, seller_id, line_total_minor, commission_bps FROM order_items WHERE order_id = $1`, [order.id], c);
    for (const it of items.rows) {
      const cm = commission(it.line_total_minor, it.commission_bps);
      await query(`INSERT INTO commissions(order_item_id, seller_id, gross_minor, commission_minor, net_minor) VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (order_item_id) DO NOTHING`, [it.id, it.seller_id, it.line_total_minor, cm.commissionMinor, cm.netMinor], c);
    }
    await notify(c, order.customer_id, 'order_paid', `Order ${order.order_number} confirmed`, `Thanks! We received your payment of ${(order.total_minor / 100).toFixed(2)} ${order.currency}.`, `order_paid:${order.id}`);
    await emit(c, 'order.paid', { orderId: order.id }, `order.paid:${order.id}`);
    await markEvent('PROCESSED');
    return { duplicate: false, action: 'order_paid', orderId: order.id };
  });
  inc('ms_payment_events_total', { type: ev.type, duplicate: String(result.duplicate) });
  if (result.action === 'auto_refund' && 'paymentId' in result) {
    // Outside the inbox transaction; issueRefund is itself idempotent by key.
    await issueRefund({ orderId: result.orderId!, amountMinor: null, reason: 'Payment received after order closed', actorId: null, idempotencyKey: `auto_refund:${result.paymentId}` })
      .catch((err) => logger.error({ err, orderId: result.orderId }, 'auto-refund failed; outbox job will retry'));
  }
  return result;
}
