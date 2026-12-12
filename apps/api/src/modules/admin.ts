import { Router } from 'express';
import { z } from 'zod';
import { ROLES, paginationSchema } from '@marketsphere/shared';
import { pool, query, tx } from '../lib/db.js';
import { ah, ok, pageMeta } from '../lib/http.js';
import { conflict, notFound } from '../lib/errors.js';
import { validate } from '../middleware/validate.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { audit } from '../lib/audit.js';
import { emit } from '../lib/outbox.js';
import { reconcile, repairReserved } from '../services/reconciliation.js';

export const adminRouter = Router();
const admin = [authenticate, requirePermission('user:manage')];

adminRouter.get('/admin/users', ...admin, validate(paginationSchema.extend({ q: z.string().trim().max(100).optional(), role: z.enum(ROLES).optional() }), 'query'), ah(async (req, res) => {
  const { page, pageSize, q, role } = req.query as any;
  const params = [q ?? null, role ?? null];
  const where = `WHERE deleted_at IS NULL AND ($1::text IS NULL OR email ILIKE '%' || $1 || '%' OR full_name ILIKE '%' || $1 || '%') AND ($2::text IS NULL OR role = $2)`;
  const total = (await query(`SELECT count(*)::int n FROM users ${where}`, params)).rows[0].n;
  const r = await query(`SELECT id, email, full_name, role, status, created_at, locked_until FROM users ${where} ORDER BY created_at DESC LIMIT $3 OFFSET $4`, [...params, pageSize, (page - 1) * pageSize]);
  ok(res, r.rows, 200, pageMeta(page, pageSize, total));
}));

adminRouter.patch('/admin/users/:id', ...admin, validate(z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']).optional(), role: z.enum(['CUSTOMER', 'WAREHOUSE', 'SUPPORT', 'ADMIN']).optional() })), ah(async (req, res) => {
  if (req.params.id === req.user!.id) throw conflict('SELF_MODIFICATION', 'Admins cannot change their own role or status');
  const out = await tx(async (c) => {
    const r = await query(`UPDATE users SET status = COALESCE($2,status), role = COALESCE($3,role) WHERE id = $1 AND deleted_at IS NULL RETURNING id, email, role, status`,
      [req.params.id, req.body.status ?? null, req.body.role ?? null], c);
    if (!r.rows[0]) throw notFound('User');
    if (req.body.status === 'SUSPENDED') await query(`UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [req.params.id], c);
    await audit(c, req, 'user.update', 'user', req.params.id, req.body);
    return r.rows[0];
  });
  ok(res, out);
}));

adminRouter.get('/admin/audit-logs', authenticate, requirePermission('audit:read'),
  validate(paginationSchema.extend({ action: z.string().max(80).optional(), entityType: z.string().max(60).optional() }), 'query'), ah(async (req, res) => {
    const { page, pageSize, action, entityType } = req.query as any;
    const r = await query(`SELECT a.id, a.action, a.entity_type, a.entity_id, a.actor_role, a.request_id, a.metadata, a.created_at, u.email AS actor_email
      FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id WHERE ($1::text IS NULL OR a.action LIKE $1 || '%') AND ($2::text IS NULL OR a.entity_type = $2)
      ORDER BY a.id DESC LIMIT $3 OFFSET $4`, [action ?? null, entityType ?? null, pageSize, (page - 1) * pageSize]);
    ok(res, r.rows);
  }));

adminRouter.get('/admin/ops/reconciliation', authenticate, requirePermission('audit:read'), ah(async (_req, res) => ok(res, await reconcile())));
adminRouter.post('/admin/ops/reconciliation/repair-reserved', authenticate, requirePermission('audit:read'), ah(async (req, res) => {
  const out = await repairReserved();
  await audit(pool, req, 'ops.repair_reserved', 'inventory', null, { repaired: out.repaired.length });
  ok(res, out);
}));
adminRouter.get('/admin/ops/failed-jobs', authenticate, requirePermission('audit:read'), ah(async (_req, res) => {
  const [jobs, outbox] = await Promise.all([
    query(`SELECT * FROM failed_jobs WHERE resolved_at IS NULL ORDER BY failed_at DESC LIMIT 100`),
    query(`SELECT status, count(*)::int AS n FROM outbox_events GROUP BY status`)
  ]);
  ok(res, { failedJobs: jobs.rows, outbox: outbox.rows });
}));
/** Controlled recovery path for the dead-letter queue: re-emit through the outbox with a new dedupe key. */
adminRouter.post('/admin/ops/failed-jobs/:id/retry', authenticate, requirePermission('audit:read'), ah(async (req, res) => {
  const out = await tx(async (c) => {
    const j = await query(`SELECT * FROM failed_jobs WHERE id = $1 AND resolved_at IS NULL FOR UPDATE`, [req.params.id], c);
    if (!j.rows[0]) throw notFound('Failed job');
    await emit(c, j.rows[0].name, j.rows[0].payload, `retry:${j.rows[0].id}:${Date.now()}`);
    await query(`UPDATE failed_jobs SET resolved_at = now() WHERE id = $1`, [req.params.id], c);
    await audit(c, req, 'ops.retry_job', 'failed_job', req.params.id);
    return { requeued: true };
  });
  ok(res, out);
}));

adminRouter.get('/admin/feature-flags', authenticate, requirePermission('ai:admin'), ah(async (_req, res) => ok(res, (await query(`SELECT * FROM feature_flags ORDER BY key`)).rows)));
adminRouter.patch('/admin/feature-flags/:key', authenticate, requirePermission('ai:admin'), validate(z.object({ enabled: z.boolean(), note: z.string().max(200).optional() })), ah(async (req, res) => {
  const r = await query(`UPDATE feature_flags SET enabled = $2, note = COALESCE($3, note), updated_by = $4, updated_at = now() WHERE key = $1 RETURNING *`,
    [req.params.key, req.body.enabled, req.body.note ?? null, req.user!.id]);
  if (!r.rows[0]) throw notFound('Feature flag');
  await audit(pool, req, 'feature_flag.update', 'feature_flag', req.params.key, req.body);
  ok(res, r.rows[0]);
}));
