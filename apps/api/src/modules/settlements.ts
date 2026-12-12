import { Router } from 'express';
import { z } from 'zod';
import { pool, query } from '../lib/db.js';
import { ah, ok } from '../lib/http.js';
import { notFound } from '../lib/errors.js';
import { validate } from '../middleware/validate.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { audit } from '../lib/audit.js';
import { runSettlements } from '../services/settlements.js';

export const settlementsRouter = Router();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

settlementsRouter.get('/seller/commissions', authenticate, requirePermission('settlement:read:own'), ah(async (req, res) => {
  const r = await query(`SELECT c.*, oi.sku, oi.product_title, o.order_number, o.paid_at FROM commissions c JOIN order_items oi ON oi.id = c.order_item_id
    JOIN orders o ON o.id = oi.order_id WHERE c.seller_id = $1 ORDER BY o.paid_at DESC LIMIT 200`, [req.user!.sellerId]);
  ok(res, r.rows);
}));
settlementsRouter.get('/seller/settlements', authenticate, requirePermission('settlement:read:own'), ah(async (req, res) => {
  ok(res, (await query(`SELECT * FROM settlements WHERE seller_id = $1 ORDER BY period_end DESC`, [req.user!.sellerId])).rows);
}));
settlementsRouter.get('/admin/settlements', authenticate, requirePermission('settlement:run'), ah(async (_req, res) => {
  ok(res, (await query(`SELECT st.*, s.business_name FROM settlements st JOIN sellers s ON s.id = st.seller_id ORDER BY st.created_at DESC LIMIT 200`)).rows);
}));
settlementsRouter.post('/admin/settlements/run', authenticate, requirePermission('settlement:run'), validate(z.object({ periodStart: date, periodEnd: date })), ah(async (req, res) => {
  const out = await runSettlements(req.body.periodStart, req.body.periodEnd);
  await audit(pool, req, 'settlement.run', 'settlement', null, { ...req.body, created: out.created });
  ok(res, out, out.created ? 201 : 200);
}));
settlementsRouter.post('/admin/settlements/:id/mark-paid', authenticate, requirePermission('settlement:run'), ah(async (req, res) => {
  const r = await query(`UPDATE settlements SET status = 'PAID', paid_at = now() WHERE id = $1 AND status = 'PENDING' RETURNING *`, [req.params.id]);
  if (!r.rows[0]) throw notFound('Pending settlement');
  await audit(pool, req, 'settlement.paid', 'settlement', req.params.id);
  ok(res, r.rows[0]);
}));
