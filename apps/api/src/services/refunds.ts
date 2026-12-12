import { query, tx } from '../lib/db.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { notify } from '../lib/outbox.js';
import { inc } from '../lib/metrics.js';
import { paymentProvider } from '../adapters/payment.js';
import { transition } from './orders.js';

/**
 * Two-phase, idempotent refund:
 *  Phase 1 (tx): lock payment, check refundable balance, insert PENDING refund with UNIQUE idempotency_key and
 *                reserve the amount on payments.refunded_minor. A concurrent duplicate hits the unique key.
 *  Provider call: idempotent by the same key (retries return the same provider refund).
 *  Phase 2 (tx): mark SUCCEEDED (+order status, commission reversal) or FAILED (+release the reserved amount).
 */
export async function issueRefund(i: { orderId: string; amountMinor: number | null; reason: string; actorId: string | null; idempotencyKey: string; returnId?: string }) {
  const prior = await query(`SELECT * FROM refunds WHERE idempotency_key = $1`, [i.idempotencyKey]);
  if (prior.rows[0] && prior.rows[0].status !== 'PENDING') return { refund: prior.rows[0], replayed: true };

  const pending = prior.rows[0] ?? await tx(async (c) => {
    const p = await query(`SELECT * FROM payments WHERE order_id = $1 AND status = 'SUCCEEDED' FOR UPDATE`, [i.orderId], c);
    const pay = p.rows[0];
    if (!pay) throw unprocessable('NOT_REFUNDABLE', 'Order has no captured payment to refund');
    const remaining = pay.amount_minor - pay.refunded_minor;
    const amount = i.amountMinor ?? remaining;
    if (amount <= 0 || amount > remaining) throw conflict('REFUND_EXCEEDS_BALANCE', 'Refund amount exceeds the refundable balance', { requested: amount, refundable: remaining });
    const r = await query(`INSERT INTO refunds(order_id, payment_id, return_id, amount_minor, status, idempotency_key, reason, created_by)
        VALUES ($1,$2,$3,$4,'PENDING',$5,$6,$7) RETURNING *`, [i.orderId, pay.id, i.returnId ?? null, amount, i.idempotencyKey, i.reason, i.actorId], c);
    await query(`UPDATE payments SET refunded_minor = refunded_minor + $2 WHERE id = $1`, [pay.id, amount], c);
    return r.rows[0];
  }).catch(async (err) => {
    if (err?.code === '23505') { // concurrent duplicate request with the same key, or second refund for the same return
      const again = await query(`SELECT * FROM refunds WHERE idempotency_key = $1`, [i.idempotencyKey]);
      if (again.rows[0]) return again.rows[0];
      throw conflict('DUPLICATE_REFUND', 'A refund for this return already exists');
    }
    throw err;
  });

  const pay = (await query(`SELECT provider_payment_id FROM payments WHERE id = $1`, [pending.payment_id])).rows[0];
  const out = await paymentProvider.refund({ providerPaymentId: pay.provider_payment_id, amountMinor: pending.amount_minor, idempotencyKey: i.idempotencyKey });

  const refund = await tx(async (c) => {
    const cur = await query(`SELECT * FROM refunds WHERE id = $1 FOR UPDATE`, [pending.id], c);
    if (cur.rows[0].status !== 'PENDING') return cur.rows[0]; // finished by a concurrent caller
    if (out.status === 'FAILED') {
      await query(`UPDATE payments SET refunded_minor = refunded_minor - $2 WHERE id = $1`, [pending.payment_id, pending.amount_minor], c);
      return (await query(`UPDATE refunds SET status = 'FAILED', provider_refund_id = $2 WHERE id = $1 RETURNING *`, [pending.id, out.providerRefundId], c)).rows[0];
    }
    const o = await query(`UPDATE orders SET refunded_minor = refunded_minor + $2 WHERE id = $1 RETURNING *`, [i.orderId, pending.amount_minor], c);
    const order = o.rows[0];
    const full = order.refunded_minor >= order.total_minor;
    if (order.status !== 'CANCELLED') await transition(c, i.orderId, full ? 'REFUNDED' : 'PARTIALLY_REFUNDED', i.actorId, `refund ${pending.id}`);
    // Reverse seller commissions proportionally to the refunded share of goods value.
    const items = await query(`SELECT oi.id, c.gross_minor, c.reversed_minor FROM order_items oi JOIN commissions c ON c.order_item_id = oi.id WHERE oi.order_id = $1`, [i.orderId], c);
    const goods = items.rows.reduce((a, r) => a + r.gross_minor, 0);
    let toReverse = Math.min(pending.amount_minor, Math.max(0, goods - items.rows.reduce((a, r) => a + r.reversed_minor, 0)));
    for (const it of items.rows) {
      const share = Math.min(it.gross_minor - it.reversed_minor, toReverse);
      if (share > 0) { await query(`UPDATE commissions SET reversed_minor = reversed_minor + $2 WHERE id = (SELECT id FROM commissions WHERE order_item_id = $1)`, [it.id, share], c); toReverse -= share; }
    }
    await notify(c, order.customer_id, 'refund_issued', `Refund issued for ${order.order_number}`, `We refunded ${(pending.amount_minor / 100).toFixed(2)} ${order.currency}.`, `refund:${pending.id}`);
    return (await query(`UPDATE refunds SET status = 'SUCCEEDED', provider_refund_id = $2 WHERE id = $1 RETURNING *`, [pending.id, out.providerRefundId], c)).rows[0];
  });
  inc('ms_refunds_total', { status: refund.status });
  if (refund.status === 'FAILED') throw new (await import('../lib/errors.js')).AppError(502, 'REFUND_PROVIDER_FAILED', 'The payment provider declined the refund; no money was moved', { refundId: refund.id });
  return { refund, replayed: false };
}

export async function getRefundable(orderId: string) {
  const p = await query(`SELECT amount_minor - refunded_minor AS refundable FROM payments WHERE order_id = $1 AND status = 'SUCCEEDED'`, [orderId]);
  if (!p.rows[0]) throw notFound('Captured payment');
  return p.rows[0].refundable as number;
}
