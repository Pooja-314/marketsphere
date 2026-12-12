import { Router } from 'express';
import { z } from 'zod';
import { pool, query } from '../lib/db.js';
import { ah, ok } from '../lib/http.js';
import { notFound } from '../lib/errors.js';
import { validate } from '../middleware/validate.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { audit } from '../lib/audit.js';
import { loadOrderFor } from './orders.js';

export const supportRouter = Router();

supportRouter.post('/support/tickets', authenticate, validate(z.object({ subject: z.string().trim().min(3).max(160), body: z.string().trim().max(3000).default(''), orderId: z.string().uuid().optional() })), ah(async (req, res) => {
  if (req.body.orderId) await loadOrderFor(req, req.body.orderId);
  const r = await query(`INSERT INTO support_tickets(customer_id, order_id, subject, body) VALUES ($1,$2,$3,$4) RETURNING *`, [req.user!.id, req.body.orderId ?? null, req.body.subject, req.body.body]);
  ok(res, r.rows[0], 201);
}));
supportRouter.get('/support/tickets', authenticate, ah(async (req, res) => {
  const staff = ['SUPPORT', 'ADMIN'].includes(req.user!.role);
  const r = await query(`SELECT t.*, u.full_name AS customer_name, o.order_number FROM support_tickets t JOIN users u ON u.id = t.customer_id LEFT JOIN orders o ON o.id = t.order_id
    WHERE ($1::uuid IS NULL OR t.customer_id = $1) ORDER BY (t.status = 'RESOLVED'), t.created_at DESC LIMIT 100`, [staff ? null : req.user!.id]);
  ok(res, r.rows);
}));
supportRouter.patch('/support/tickets/:id', authenticate, requirePermission('dispute:manage'), validate(z.object({ status: z.enum(['OPEN', 'PENDING', 'RESOLVED']), priority: z.enum(['LOW', 'NORMAL', 'HIGH']).optional() })), ah(async (req, res) => {
  const r = await query(`UPDATE support_tickets SET status = $2, priority = COALESCE($3, priority), assigned_to = $4, resolved_at = CASE WHEN $2 = 'RESOLVED' THEN now() END
    WHERE id = $1 RETURNING *`, [req.params.id, req.body.status, req.body.priority ?? null, req.user!.id]);
  if (!r.rows[0]) throw notFound('Ticket');
  ok(res, r.rows[0]);
}));

/** Customer lookup for support: minimal fields only (no password hashes, no tokens). */
supportRouter.get('/support/customers', authenticate, requirePermission('user:lookup'), validate(z.object({ q: z.string().trim().min(2).max(100) }), 'query'), ah(async (req, res) => {
  const q = (req.query as any).q;
  const r = await query(`SELECT u.id, u.email, u.full_name, u.status, u.created_at,
      (SELECT count(*) FROM orders o WHERE o.customer_id = u.id)::int AS orders,
      COALESCE((SELECT sum(total_minor) FROM orders o WHERE o.customer_id = u.id AND o.paid_at IS NOT NULL),0)::bigint AS lifetime_minor
    FROM users u WHERE u.role = 'CUSTOMER' AND (u.email ILIKE '%' || $1 || '%' OR u.full_name ILIKE '%' || $1 || '%') ORDER BY u.created_at DESC LIMIT 20`, [q]);
  await audit(pool, req, 'support.customer_lookup', 'user', null, { resultCount: r.rowCount });
  ok(res, r.rows);
}));
supportRouter.get('/support/customers/:id', authenticate, requirePermission('user:lookup'), ah(async (req, res) => {
  const u = await query(`SELECT id, email, full_name, status, created_at FROM users WHERE id = $1 AND role = 'CUSTOMER'`, [req.params.id]);
  if (!u.rows[0]) throw notFound('Customer');
  const [orders, returns, tickets] = await Promise.all([
    query(`SELECT id, order_number, status, total_minor, created_at FROM orders WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 25`, [req.params.id]),
    query(`SELECT r.id, r.status, r.created_at, o.order_number FROM returns r JOIN orders o ON o.id = r.order_id WHERE r.customer_id = $1 ORDER BY r.created_at DESC LIMIT 25`, [req.params.id]),
    query(`SELECT id, subject, status, created_at FROM support_tickets WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 25`, [req.params.id])
  ]);
  await audit(pool, req, 'support.customer_view', 'user', req.params.id);
  ok(res, { ...u.rows[0], orders: orders.rows, returns: returns.rows, tickets: tickets.rows });
}));

supportRouter.post('/disputes', authenticate, validate(z.object({ orderId: z.string().uuid(), type: z.enum(['NOT_RECEIVED', 'NOT_AS_DESCRIBED', 'PAYMENT', 'OTHER']), description: z.string().trim().min(10).max(2000) })), ah(async (req, res) => {
  const { order } = await loadOrderFor(req, req.body.orderId);
  if (order.customer_id !== req.user!.id) throw notFound('Order');
  const r = await query(`INSERT INTO disputes(order_id, opened_by, type, description) VALUES ($1,$2,$3,$4) RETURNING *`, [order.id, req.user!.id, req.body.type, req.body.description]);
  ok(res, r.rows[0], 201);
}));
supportRouter.get('/disputes', authenticate, requirePermission('dispute:manage'), ah(async (_req, res) => {
  ok(res, (await query(`SELECT d.*, o.order_number, u.full_name AS opened_by_name FROM disputes d JOIN orders o ON o.id = d.order_id JOIN users u ON u.id = d.opened_by
    ORDER BY (d.status IN ('RESOLVED','REJECTED')), d.created_at DESC LIMIT 100`)).rows);
}));
supportRouter.patch('/disputes/:id', authenticate, requirePermission('dispute:manage'), validate(z.object({ status: z.enum(['INVESTIGATING', 'RESOLVED', 'REJECTED']), resolution: z.string().trim().max(2000).optional() })), ah(async (req, res) => {
  const r = await query(`UPDATE disputes SET status = $2, resolution = COALESCE($3, resolution), assigned_to = $4 WHERE id = $1 RETURNING *`, [req.params.id, req.body.status, req.body.resolution ?? null, req.user!.id]);
  if (!r.rows[0]) throw notFound('Dispute');
  await audit(pool, req, 'dispute.update', 'dispute', req.params.id, { status: req.body.status });
  ok(res, r.rows[0]);
}));
