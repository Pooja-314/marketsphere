import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { can, canTransition } from '@marketsphere/shared';
import { query, tx } from '../lib/db.js';
import { AppError, conflict, forbidden, notFound, unprocessable } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { logger } from '../lib/logger.js';
import { notify } from '../lib/outbox.js';
import { inc } from '../lib/metrics.js';
import { paymentProvider, type ProviderRefund } from '../adapters/payment.js';
import { transition } from './orders.js';

/** Limits from the staff refund playbook (apps/ai-service/data/knowledge/v1/staff-playbook.md). */
export const SECOND_APPROVER_ABOVE_MINOR = 50_000; // 500 USD; migration 006 enforces the same number
export const GOODWILL_LIMIT_PERCENT = 15;
const PROVIDER_TIMEOUT_MS = 7_000; // below the AI tool client's 8 s, so it receives our answer instead of its own timeout

/** Other currencies always need a second approver: there is no exchange rate to compare them with 500 USD. */
const needsSecondApprover = (amountMinor: number, currency: string) => currency !== 'USD' || amountMinor > SECOND_APPROVER_ABOVE_MINOR;
const CLOSED_WITHOUT_MONEY = ['FAILED', 'REJECTED'];
const UNSETTLED = ['PENDING', 'UNKNOWN'];

const auditRefund = (c: PoolClient, req: Request | null, event: string, r: any) =>
  audit(c, req, `refund.${event}`, 'refund', r.id, {
    orderId: r.order_id, returnId: r.return_id, amountMinor: r.amount_minor, currency: r.currency, reason: r.reason, status: r.status,
    initiatedBy: r.created_by, approvedBy: r.approved_by, providerRefundId: r.provider_refund_id, providerResponse: r.provider_response
  });

/** Access tokens outlive a suspension or role change by up to 15 minutes; money decisions use the current record. */
async function assertCanRefund(c: PoolClient, userId: string) {
  const u = (await query(`SELECT role, status FROM users WHERE id = $1 AND deleted_at IS NULL`, [userId], c)).rows[0];
  if (u?.status !== 'ACTIVE' || !can(u.role, 'refund:issue')) throw forbidden();
}

/** Lock order is always payment, then refund. */
async function lockRefund(c: PoolClient, id: string) {
  const p = await query(`SELECT p.id FROM payments p JOIN refunds r ON r.payment_id = p.id WHERE r.id = $1 FOR UPDATE OF p`, [id], c);
  if (!p.rows[0]) throw notFound('Refund');
  return (await query(`SELECT * FROM refunds WHERE id = $1 FOR UPDATE`, [id], c)).rows[0];
}
const releaseBalance = (c: PoolClient, r: any) => query(`UPDATE payments SET refunded_minor = refunded_minor - $2 WHERE id = $1`, [r.payment_id, r.amount_minor], c);

interface RefundInput {
  orderId: string; amountMinor: number | null; reason: string; idempotencyKey: string; returnId?: string;
  /** Staff member who asked for the refund; null = system (payment captured for a closed order). */
  actorId: string | null;
  /** Second staff member, when the caller has already verified their approval. */
  approverId?: string;
  req?: Request;
}

/**
 * Every refund (return, goodwill, AI, system) goes through here:
 *  1. claim (tx): under the payment row lock, check balance and policy, reserve the amount and insert the refund,
 *     as AWAITING_APPROVAL when a second person must approve it.
 *  2. submit: call the provider with the row's own idempotency key, so repeating an attempt never pays twice.
 *  3. settle (tx): record what the provider confirmed. Only SUCCEEDED moves the return, order and commissions.
 * A FAILED attempt stays as history; the same request then starts a new row with a new provider key (`<key>#2`).
 */
export async function issueRefund(i: RefundInput) {
  const { refund, replayed } = await tx((c) => claim(c, i)).catch((err) => {
    if (err?.code === '23505') throw conflict('DUPLICATE_REFUND', 'This idempotency key or return is already used by another refund');
    throw err;
  });
  return { refund: UNSETTLED.includes(refund.status) ? await submit(refund, i.req ?? null) : refund, replayed };
}

async function claim(c: PoolClient, i: RefundInput) {
  for (const id of [i.actorId, i.approverId]) if (id) await assertCanRefund(c, id);
  const pay = (await query(`SELECT * FROM payments WHERE order_id = $1 AND status = 'SUCCEEDED' FOR UPDATE`, [i.orderId], c)).rows[0];
  if (!pay) throw unprocessable('NOT_REFUNDABLE', 'Order has no captured payment to refund');

  const attempts = (await query(`SELECT * FROM refunds WHERE order_id = $1 AND (idempotency_key = $2 OR starts_with(idempotency_key, $2 || '#'))`, [i.orderId, i.idempotencyKey], c)).rows;
  const live = attempts.find((r) => !CLOSED_WITHOUT_MONEY.includes(r.status));
  if (live) {
    if (i.amountMinor !== null && i.amountMinor !== live.amount_minor) throw conflict('IDEMPOTENCY_KEY_REUSED', 'This idempotency key was already used for a different amount');
    return { refund: live, replayed: true };
  }

  const remaining = pay.amount_minor - pay.refunded_minor;
  const amount = i.amountMinor ?? remaining;
  if (amount <= 0 || amount > remaining) throw conflict('REFUND_EXCEEDS_BALANCE', 'Refund amount exceeds the refundable balance', { requested: amount, refundable: remaining });
  const order = (await query(`SELECT status, refunded_minor, total_minor FROM orders WHERE id = $1`, [i.orderId], c)).rows[0];
  const target = order.refunded_minor + amount >= order.total_minor ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
  if (order.status !== 'CANCELLED' && !canTransition(order.status, target)) throw conflict('INVALID_STATE_TRANSITION', `Order cannot move from ${order.status} to ${target}`);

  let secondApprover = false;
  if (i.actorId) {
    const used = (await query(`SELECT
        COALESCE(sum(amount_minor) FILTER (WHERE return_id IS NULL AND created_by IS NOT NULL), 0)::bigint AS goodwill,
        COALESCE(sum(amount_minor) FILTER (WHERE created_by IS NOT NULL AND approved_by IS NULL AND status <> 'AWAITING_APPROVAL'), 0)::bigint AS unapproved,
        COALESCE(bool_or(status = 'UNKNOWN'), false) AS unknown
      FROM refunds WHERE order_id = $1 AND status NOT IN ('FAILED','REJECTED')`, [i.orderId], c)).rows[0];
    if (!i.returnId) {
      if (used.unknown) throw conflict('REFUND_OUTCOME_UNKNOWN', 'An earlier refund on this order has no confirmed outcome; check it before issuing another');
      // Compared in whole minor units x 100, so nothing is rounded.
      if ((used.goodwill + amount) * 100 > pay.amount_minor * GOODWILL_LIMIT_PERCENT) {
        throw conflict('GOODWILL_LIMIT_EXCEEDED', `Goodwill refunds are limited to ${GOODWILL_LIMIT_PERCENT}% of the amount paid for the order`,
          { requested: amount, alreadyUsed: used.goodwill, limit: Math.floor((pay.amount_minor * GOODWILL_LIMIT_PERCENT) / 100) });
      }
    }
    // Counted per order, so a large refund cannot be split into smaller unapproved ones.
    secondApprover = needsSecondApprover(used.unapproved + amount, pay.currency);
  }
  if (i.approverId && i.approverId === i.actorId) throw new AppError(403, 'FOUR_EYES_REQUIRED', 'A different staff member must approve this refund');

  const key = attempts.length ? `${i.idempotencyKey}#${attempts.length + 1}` : i.idempotencyKey;
  const refund = (await query(`INSERT INTO refunds(order_id, payment_id, return_id, amount_minor, currency, status, idempotency_key, reason, created_by, approved_by, approved_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::uuid, CASE WHEN $10::uuid IS NOT NULL THEN now() END) RETURNING *`,
    [i.orderId, pay.id, i.returnId ?? null, amount, pay.currency, secondApprover && !i.approverId ? 'AWAITING_APPROVAL' : 'PENDING', key, i.reason, i.actorId, i.approverId ?? null], c)).rows[0];
  await query(`UPDATE payments SET refunded_minor = refunded_minor + $2 WHERE id = $1`, [pay.id, amount], c);
  await auditRefund(c, i.req ?? null, 'requested', refund);
  return { refund, replayed: false };
}

/** Second staff member approves (and the refund is submitted), or anyone authorised declines it. */
export async function decideRefund(id: string, decision: 'APPROVE' | 'REJECT', req: Request) {
  const me = req.user!.id;
  const refund = await tx(async (c) => {
    await assertCanRefund(c, me);
    const r = await lockRefund(c, id);
    if (decision === 'APPROVE' && r.approved_by === me && [...UNSETTLED, 'SUCCEEDED'].includes(r.status)) return r; // double click
    if (r.status !== 'AWAITING_APPROVAL') throw conflict('REFUND_ALREADY_DECIDED', `This refund is ${r.status}`);
    if (decision === 'APPROVE' && r.created_by === me) throw new AppError(403, 'FOUR_EYES_REQUIRED', 'A different staff member must approve this refund');
    const u = decision === 'APPROVE'
      ? await query(`UPDATE refunds SET status = 'PENDING', approved_by = $2, approved_at = now() WHERE id = $1 RETURNING *`, [id, me], c)
      : await query(`UPDATE refunds SET status = 'REJECTED', completed_at = now() WHERE id = $1 RETURNING *`, [id], c);
    if (decision === 'REJECT') await releaseBalance(c, r);
    await auditRefund(c, req, decision === 'APPROVE' ? 'approved' : 'rejected', u.rows[0]);
    return u.rows[0];
  });
  return UNSETTLED.includes(refund.status) ? submit(refund, req) : refund;
}

/** Ask the provider again about a refund that has no confirmed outcome. */
export async function recheckRefund(id: string, req: Request) {
  const refund = (await query(`SELECT * FROM refunds WHERE id = $1`, [id])).rows[0];
  if (!refund) throw notFound('Refund');
  if (!UNSETTLED.includes(refund.status)) throw conflict('REFUND_NOT_UNSETTLED', `This refund is ${refund.status}`);
  return submit(refund, req);
}

/**
 * Once the provider has given a reference, only look it up. Without one, repeat the request with the same key, but
 * never after the provider may have forgotten that key: it would then pay a second time.
 */
async function submit(refund: any, req: Request | null) {
  if (refund.created_by && !refund.approved_by && needsSecondApprover(refund.amount_minor, refund.currency)) {
    throw conflict('SECOND_APPROVER_REQUIRED', 'This refund needs a second approver before it can be sent');
  }
  if (!refund.provider_refund_id && Date.now() - new Date(refund.approved_at ?? refund.created_at).getTime() > paymentProvider.idempotencyWindowMs) {
    throw conflict('REFUND_NEEDS_MANUAL_REVIEW', 'This refund is too old to repeat safely. Check it in the payment provider dashboard', { refundId: refund.id });
  }
  const pay = (await query(`SELECT provider_payment_id FROM payments WHERE id = $1`, [refund.payment_id])).rows[0];
  let out: ProviderRefund | null = null; // null = no answer, so we cannot say whether money moved
  let timer: NodeJS.Timeout | undefined;
  try {
    out = await Promise.race([
      refund.provider_refund_id ? paymentProvider.getRefund(refund.provider_refund_id)
        : paymentProvider.refund({ providerPaymentId: pay.provider_payment_id, amountMinor: refund.amount_minor, idempotencyKey: refund.idempotency_key }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('provider timeout')), PROVIDER_TIMEOUT_MS); })
    ]);
  } catch (err) {
    logger.error({ refundId: refund.id, err: err instanceof Error ? err.message : String(err) }, 'refund outcome unknown');
  } finally { clearTimeout(timer); }

  const done = await tx((c) => settle(c, refund.id, out, req));
  inc('ms_refunds_total', { status: done.status });
  if (done.status === 'FAILED') throw new AppError(502, 'REFUND_PROVIDER_FAILED', 'The payment provider declined the refund; no money was moved', { refundId: done.id });
  if (done.status === 'UNKNOWN') throw new AppError(502, 'REFUND_OUTCOME_UNKNOWN', 'The payment provider did not confirm this refund. Check it again before issuing another', { refundId: done.id });
  return done;
}

/** Record the provider's answer once. Runs inside the caller's transaction (also used by the payment webhook). */
export async function settle(c: PoolClient, id: string, out: ProviderRefund | null, req: Request | null) {
  const cur = await lockRefund(c, id);
  if (!UNSETTLED.includes(cur.status)) {
    if (out?.status === 'SUCCEEDED' && cur.status !== 'SUCCEEDED') {
      logger.error({ refundId: id, status: cur.status }, 'provider confirmed a refund that is closed here; reconcile manually');
      await auditRefund(c, req, 'conflict', { ...cur, provider_refund_id: out.providerRefundId });
    }
    return cur; // finished by a concurrent caller
  }
  const status = out?.status ?? 'UNKNOWN';
  const response = out ? { status: out.status, failureReason: out.failureReason } : { status: 'NO_CONFIRMATION' };
  const refund = (await query(`UPDATE refunds SET status = $2, provider_refund_id = COALESCE($3, provider_refund_id), provider_response = $4,
      completed_at = CASE WHEN $2 IN ('SUCCEEDED','FAILED') THEN now() END WHERE id = $1 RETURNING *`, [id, status, out?.providerRefundId ?? null, response], c)).rows[0];
  await auditRefund(c, req, status.toLowerCase(), refund);
  if (status === 'FAILED') await releaseBalance(c, refund);
  if (status !== 'SUCCEEDED') return refund;

  if (refund.return_id) {
    const moved = await query(`UPDATE returns SET status = 'REFUNDED' WHERE id = $1 AND status <> 'REFUNDED'`, [refund.return_id], c);
    if (moved.rowCount) await query(`UPDATE order_items oi SET refunded_qty = LEAST(oi.quantity, oi.refunded_qty + ri.quantity) FROM return_items ri WHERE ri.order_item_id = oi.id AND ri.return_id = $1`, [refund.return_id], c);
  }
  const order = (await query(`UPDATE orders SET refunded_minor = refunded_minor + $2 WHERE id = $1 RETURNING *`, [refund.order_id, refund.amount_minor], c)).rows[0];
  const target = order.refunded_minor >= order.total_minor ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
  // The money has moved: if the order shipped meanwhile, keep its status rather than lose the record of the refund.
  if (canTransition(order.status, target)) await transition(c, refund.order_id, target, refund.created_by, `refund ${refund.id}`);
  // Reverse seller commissions proportionally to the refunded share of goods value.
  const items = await query(`SELECT oi.id, c.gross_minor, c.reversed_minor FROM order_items oi JOIN commissions c ON c.order_item_id = oi.id WHERE oi.order_id = $1`, [refund.order_id], c);
  const goods = items.rows.reduce((a, r) => a + r.gross_minor, 0);
  let toReverse = Math.min(refund.amount_minor, Math.max(0, goods - items.rows.reduce((a, r) => a + r.reversed_minor, 0)));
  for (const it of items.rows) {
    const share = Math.min(it.gross_minor - it.reversed_minor, toReverse);
    if (share > 0) { await query(`UPDATE commissions SET reversed_minor = reversed_minor + $2 WHERE id = (SELECT id FROM commissions WHERE order_item_id = $1)`, [it.id, share], c); toReverse -= share; }
  }
  await notify(c, order.customer_id, 'refund_issued', `Refund issued for ${order.order_number}`, `We refunded ${(refund.amount_minor / 100).toFixed(2)} ${order.currency}.`, `refund:${refund.id}`);
  return refund;
}

export async function getRefundable(orderId: string) {
  const p = await query(`SELECT amount_minor - refunded_minor AS refundable FROM payments WHERE order_id = $1 AND status = 'SUCCEEDED'`, [orderId]);
  if (!p.rows[0]) throw notFound('Captured payment');
  return p.rows[0].refundable as number;
}
