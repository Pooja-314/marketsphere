import { Router } from 'express';
import { z } from 'zod';
import { returnRequestSchema, paginationSchema, RETURN_STATUSES } from '@marketsphere/shared';
import { pool, query } from '../lib/db.js';
import { ah, ok, pageMeta } from '../lib/http.js';
import { notFound } from '../lib/errors.js';
import { validate } from '../middleware/validate.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { idempotencyKey } from '../middleware/idempotency.js';
import { audit } from '../lib/audit.js';
import { requestReturn, moveReturn, refundReturn } from '../services/returns.js';
import { decideRefund, issueRefund, recheckRefund } from '../services/refunds.js';
import { loadOrderFor } from './orders.js';

export const returnsRouter = Router();

returnsRouter.post('/returns', authenticate, requirePermission('return:request'), validate(returnRequestSchema), ah(async (req, res) => {
  const r = await requestReturn(req.user!.id, req.body);
  await audit(pool, req, 'return.request', 'return', r.id, { orderId: req.body.orderId });
  ok(res, r, 201);
}));

returnsRouter.get('/returns', authenticate, validate(paginationSchema.extend({ status: z.enum(RETURN_STATUSES).optional() }), 'query'), ah(async (req, res) => {
  const { page, pageSize, status } = req.query as any;
  const own = req.user!.role === 'CUSTOMER';
  if (!own && !['SUPPORT', 'ADMIN'].includes(req.user!.role)) throw notFound();
  const params = [status ?? null, own ? req.user!.id : null];
  const where = `WHERE ($1::text IS NULL OR r.status = $1) AND ($2::uuid IS NULL OR r.customer_id = $2)`;
  const total = (await query(`SELECT count(*)::int n FROM returns r ${where}`, params)).rows[0].n;
  const rows = await query(`SELECT r.*, o.order_number, u.full_name AS customer_name,
      (SELECT json_agg(json_build_object('orderItemId', ri.order_item_id, 'quantity', ri.quantity, 'sku', oi.sku, 'title', oi.product_title))
         FROM return_items ri JOIN order_items oi ON oi.id = ri.order_item_id WHERE ri.return_id = r.id) AS items
    FROM returns r JOIN orders o ON o.id = r.order_id JOIN users u ON u.id = r.customer_id ${where} ORDER BY r.created_at DESC LIMIT $3 OFFSET $4`,
    [...params, pageSize, (page - 1) * pageSize]);
  ok(res, rows.rows, 200, pageMeta(page, pageSize, total));
}));

const ACTIONS = { approve: 'APPROVED', reject: 'REJECTED', receive: 'RECEIVED' } as const;
returnsRouter.patch('/returns/:id', authenticate, requirePermission('return:review'),
  validate(z.object({ action: z.enum(['approve', 'reject', 'receive']), note: z.string().trim().max(500).optional() })), ah(async (req, res) => {
    const r = await moveReturn(req.params.id, ACTIONS[req.body.action as keyof typeof ACTIONS], req.user!.id, req.body.note);
    await audit(pool, req, `return.${req.body.action}`, 'return', req.params.id);
    ok(res, r);
  }));

/** 201 refunded now, 200 already refunded, 202 not refunded yet (waiting for a second approver or the provider). */
const refundStatus = (refund: { status: string }, replayed: boolean) => (refund.status !== 'SUCCEEDED' ? 202 : replayed ? 200 : 201);

returnsRouter.post('/returns/:id/refund', authenticate, requirePermission('refund:issue'), ah(async (req, res) => {
  const out = await refundReturn(req.params.id, req);
  ok(res, out.refund, refundStatus(out.refund, out.replayed));
}));

/** Goodwill / manual refund (support). Requires Idempotency-Key: retries can never double-refund. */
returnsRouter.post('/refunds', authenticate, requirePermission('refund:issue'),
  validate(z.object({ orderId: z.string().uuid(), amountMinor: z.number().int().positive(), reason: z.string().trim().min(5).max(300) })), ah(async (req, res) => {
    const key = idempotencyKey(req);
    await loadOrderFor(req, req.body.orderId);
    const out = await issueRefund({ ...req.body, actorId: req.user!.id, idempotencyKey: `manual:${req.user!.id}:${key}`, req });
    ok(res, out.refund, refundStatus(out.refund, out.replayed), { replayed: out.replayed });
  }));

/** Refunds that still need a person: a second approver, or a check with the provider. */
returnsRouter.get('/refunds', authenticate, requirePermission('refund:issue'), validate(paginationSchema, 'query'), ah(async (req, res) => {
  const { page, pageSize } = req.query as any;
  const where = `WHERE r.status IN ('AWAITING_APPROVAL','PENDING','UNKNOWN')`;
  const total = (await query(`SELECT count(*)::int n FROM refunds r ${where}`)).rows[0].n;
  const rows = await query(`SELECT r.id, r.order_id, r.return_id, r.amount_minor, r.currency, r.status, r.reason, r.created_by, r.created_at, o.order_number, u.full_name AS requested_by
    FROM refunds r JOIN orders o ON o.id = r.order_id LEFT JOIN users u ON u.id = r.created_by ${where} ORDER BY r.created_at LIMIT $1 OFFSET $2`, [pageSize, (page - 1) * pageSize]);
  ok(res, rows.rows, 200, pageMeta(page, pageSize, total));
}));

returnsRouter.post('/refunds/:id/decision', authenticate, requirePermission('refund:issue'), validate(z.object({ decision: z.enum(['APPROVE', 'REJECT']) })), ah(async (req, res) => {
  const refund = await decideRefund(req.params.id, req.body.decision, req);
  ok(res, refund, refund.status === 'PENDING' ? 202 : 200);
}));

returnsRouter.post('/refunds/:id/recheck', authenticate, requirePermission('refund:issue'), ah(async (req, res) => {
  const refund = await recheckRefund(req.params.id, req);
  ok(res, refund, refund.status === 'PENDING' ? 202 : 200);
}));
