import type { Request } from 'express';
import { RETURN_TRANSITIONS, can, type ReturnStatus } from '@marketsphere/shared';
import { query, tx } from '../lib/db.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { notify } from '../lib/outbox.js';
import { transition } from './orders.js';
import { restock } from './inventory.js';
import { issueRefund } from './refunds.js';

export const RETURN_WINDOW_DAYS = 30;
const RETURNABLE: string[] = ['DELIVERED', 'PARTIALLY_REFUNDED', 'RETURN_REQUESTED'];

/** Deterministic eligibility used by the API, the UI and the AI agent tool (single source of truth). */
export async function returnEligibility(orderId: string) {
  const o = await query(`SELECT o.*, (SELECT max(created_at) FROM order_status_history h WHERE h.order_id = o.id AND h.to_status = 'DELIVERED') AS delivered_at
    FROM orders o WHERE o.id = $1`, [orderId]);
  const order = o.rows[0];
  if (!order) throw notFound('Order');
  const items = await query(`SELECT oi.id, oi.sku, oi.product_title, oi.quantity, oi.refunded_qty, oi.line_total_minor,
      COALESCE((SELECT sum(ri.quantity) FROM return_items ri JOIN returns r ON r.id = ri.return_id
                WHERE ri.order_item_id = oi.id AND r.status IN ('REQUESTED','APPROVED','RECEIVED','REFUNDED')),0)::int AS in_returns
    FROM order_items oi WHERE oi.order_id = $1`, [orderId]);
  const lines = items.rows.map((i) => ({ orderItemId: i.id, sku: i.sku, title: i.product_title, returnableQty: Math.max(0, i.quantity - i.in_returns) }));
  const reasons: string[] = [];
  if (!RETURNABLE.includes(order.status)) reasons.push(`Order status is ${order.status}; returns open after delivery`);
  if (order.delivered_at && Date.now() - new Date(order.delivered_at).getTime() > RETURN_WINDOW_DAYS * 86400_000) reasons.push(`Return window of ${RETURN_WINDOW_DAYS} days has passed`);
  if (!lines.some((l) => l.returnableQty > 0)) reasons.push('All items are already returned or in a return request');
  const deadline = order.delivered_at ? new Date(new Date(order.delivered_at).getTime() + RETURN_WINDOW_DAYS * 86400_000).toISOString() : null;
  return { orderId, orderNumber: order.order_number, customerId: order.customer_id, eligible: reasons.length === 0, reasons, deadline, lines, policy: `return-policy@v1 (${RETURN_WINDOW_DAYS} days from delivery)` };
}

export async function requestReturn(customerId: string, input: { orderId: string; items: { orderItemId: string; quantity: number }[]; reason: string }) {
  const el = await returnEligibility(input.orderId);
  if (el.customerId !== customerId) throw notFound('Order'); // privacy: do not reveal other customers' orders
  if (!el.eligible) throw unprocessable('RETURN_NOT_ELIGIBLE', el.reasons[0], { reasons: el.reasons });
  return tx(async (c) => {
    await query(`SELECT id FROM orders WHERE id = $1 FOR UPDATE`, [input.orderId], c); // serialize concurrent return requests
    const fresh = await returnEligibility(input.orderId);
    for (const it of input.items) {
      const line = fresh.lines.find((l) => l.orderItemId === it.orderItemId);
      if (!line) throw unprocessable('ITEM_NOT_IN_ORDER', 'Item does not belong to this order');
      if (it.quantity > line.returnableQty) throw unprocessable('RETURN_QTY_EXCEEDED', `Only ${line.returnableQty} of ${line.sku} can be returned`);
    }
    const r = await query(`INSERT INTO returns(order_id, customer_id, reason) VALUES ($1,$2,$3) RETURNING *`, [input.orderId, customerId, input.reason], c);
    for (const it of input.items) await query(`INSERT INTO return_items(return_id, order_item_id, quantity) VALUES ($1,$2,$3)`, [r.rows[0].id, it.orderItemId, it.quantity], c);
    const st = (await query(`SELECT status FROM orders WHERE id = $1`, [input.orderId], c)).rows[0].status;
    if (st !== 'RETURN_REQUESTED') await transition(c, input.orderId, 'RETURN_REQUESTED', customerId, 'return requested');
    return r.rows[0];
  });
}

export async function moveReturn(returnId: string, to: ReturnStatus, actorId: string, note?: string) {
  return tx(async (c) => {
    const r = await query(`SELECT * FROM returns WHERE id = $1 FOR UPDATE`, [returnId], c);
    const ret = r.rows[0];
    if (!ret) throw notFound('Return');
    if (!RETURN_TRANSITIONS[ret.status as ReturnStatus].includes(to)) throw conflict('INVALID_STATE_TRANSITION', `Return cannot move from ${ret.status} to ${to}`);
    await query(`UPDATE returns SET status = $2, reviewed_by = $3, review_note = COALESCE($4, review_note) WHERE id = $1`, [returnId, to, actorId, note ?? null], c);
    if (to === 'RECEIVED') {
      const items = await query(`SELECT ri.quantity, oi.variant_id, oi.warehouse_id, oi.id FROM return_items ri JOIN order_items oi ON oi.id = ri.order_item_id WHERE ri.return_id = $1`, [returnId], c);
      for (const it of items.rows) await restock(c, { variantId: it.variant_id, warehouseId: it.warehouse_id, quantity: it.quantity, key: `restock:${returnId}:${it.id}`, refId: returnId, actorId });
    }
    if (to === 'REJECTED') {
      const open = await query(`SELECT 1 FROM returns WHERE order_id = $1 AND status IN ('REQUESTED','APPROVED','RECEIVED') AND id <> $2`, [ret.order_id, returnId], c);
      const st = (await query(`SELECT status FROM orders WHERE id = $1`, [ret.order_id], c)).rows[0].status;
      if (!open.rowCount && st === 'RETURN_REQUESTED') await transition(c, ret.order_id, 'DELIVERED', actorId, 'return rejected');
    }
    await notify(c, ret.customer_id, `return_${to.toLowerCase()}`, `Return update: ${to.toLowerCase()}`, note ?? `Your return is now ${to.toLowerCase()}.`, `return:${returnId}:${to}`);
    return { ...ret, status: to };
  });
}

/**
 * Who asked for an AI-proposed refund, when `approverId` is the different staff member who approved exactly this return.
 * Read from the approval record itself: the request only carries the approver's credentials.
 */
async function agentInitiator(approvalKey: string, returnId: string, approverId: string) {
  const r = await query(`SELECT a.requested_by, u.role FROM human_approvals a JOIN users u ON u.id = a.requested_by AND u.status = 'ACTIVE'
    WHERE a.idempotency_key = $1 AND a.action = 'issue_return_refund' AND a.risk_level = 'FINANCIAL' AND a.status = 'APPROVED'
      AND a.proposed_args->>'returnId' = $2 AND a.decided_by = $3 AND a.requested_by <> $3`, [approvalKey, returnId, approverId]);
  return r.rows[0] && can(r.rows[0].role, 'refund:issue') ? (r.rows[0].requested_by as string) : null;
}

/** Refund the value of returned lines. Idempotency key derives from the return id -> never refunded twice. */
export async function refundReturn(returnId: string, req: Request) {
  const r = await query(`SELECT * FROM returns WHERE id = $1`, [returnId]);
  const ret = r.rows[0];
  if (!ret) throw notFound('Return');
  if (ret.status === 'REFUNDED') {
    const existing = await query(`SELECT * FROM refunds WHERE return_id = $1 AND status = 'SUCCEEDED'`, [returnId]);
    if (!existing.rows[0]) throw conflict('REFUND_RECORD_MISSING', 'This return is marked refunded but has no confirmed refund; it needs manual review');
    return { refund: existing.rows[0], replayed: true };
  }
  if (!['APPROVED', 'RECEIVED'].includes(ret.status)) throw conflict('RETURN_NOT_APPROVED', 'Return must be approved before refunding');
  const items = await query(`SELECT ri.quantity, oi.quantity AS ordered, oi.line_total_minor FROM return_items ri JOIN order_items oi ON oi.id = ri.order_item_id WHERE ri.return_id = $1`, [returnId]);
  const amount = items.rows.reduce((a, it) => a + Math.floor((it.line_total_minor * it.quantity) / it.ordered), 0);
  const me = req.user!.id;
  const approvalKey = req.header('idempotency-key');
  const initiator = approvalKey ? await agentInitiator(approvalKey, returnId, me) : null;
  return issueRefund({ orderId: ret.order_id, amountMinor: amount, reason: `Return ${returnId}: ${ret.reason}`, actorId: initiator ?? me,
    approverId: initiator ? me : undefined, idempotencyKey: `return:${returnId}`, returnId, req });
}
