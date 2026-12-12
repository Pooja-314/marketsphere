import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { sellerApplicationSchema, paginationSchema } from '@marketsphere/shared';
import { query, tx } from '../lib/db.js';
import { ah, ok, pageMeta } from '../lib/http.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { sha256 } from '../lib/password.js';
import { slugify } from '../lib/slug.js';
import { validate } from '../middleware/validate.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { audit } from '../lib/audit.js';
import { notify } from '../lib/outbox.js';
import { sniffMime, storage } from '../adapters/storage.js';
import { config } from '../config.js';

export const sellersRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });

sellersRouter.post('/seller-applications', authenticate, requirePermission('seller:apply'), validate(sellerApplicationSchema), ah(async (req, res) => {
  const seller = await query(`SELECT 1 FROM sellers WHERE user_id = $1`, [req.user!.id]);
  if (seller.rowCount) throw conflict('ALREADY_SELLER', 'You already have a seller account');
  const r = await tx(async (c) => {
    const a = await query(`INSERT INTO seller_applications(user_id, business_name, tax_id, contact_phone, description) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [req.user!.id, req.body.businessName, req.body.taxId, req.body.contactPhone, req.body.description], c)
      .catch((e) => { if (e.code === '23505') throw conflict('APPLICATION_PENDING', 'You already have a pending application'); throw e; });
    await audit(c, req, 'seller_application.submit', 'seller_application', a.rows[0].id);
    return a.rows[0];
  });
  ok(res, r, 201);
}));

sellersRouter.get('/seller-applications/mine', authenticate, ah(async (req, res) => {
  const r = await query(`SELECT a.id, a.business_name, a.status, a.review_note, a.created_at,
      (SELECT count(*) FROM seller_documents d WHERE d.application_id = a.id)::int AS documents
    FROM seller_applications a WHERE a.user_id = $1 ORDER BY a.created_at DESC`, [req.user!.id]);
  ok(res, r.rows);
}));

/** Safe upload: size-capped, magic-byte checked (client MIME ignored), server-generated key, hashed, owner-checked. */
sellersRouter.post('/seller-applications/:id/documents', authenticate, rateLimit({ name: 'upload', windowSec: 60, max: 10 }), upload.single('file'), ah(async (req, res) => {
  const a = await query(`SELECT * FROM seller_applications WHERE id = $1`, [req.params.id]);
  if (!a.rows[0] || a.rows[0].user_id !== req.user!.id) throw notFound('Application');
  if (a.rows[0].status !== 'PENDING') throw conflict('APPLICATION_CLOSED', 'Documents can only be added to pending applications');
  if (!req.file) throw unprocessable('FILE_REQUIRED', 'Attach a file in the "file" field');
  const kind = sniffMime(req.file.buffer);
  if (!kind) throw unprocessable('UNSUPPORTED_FILE_TYPE', 'Only PDF, PNG or JPEG files are accepted');
  const key = await storage.put('seller-docs', kind.ext, req.file.buffer);
  const name = req.file.originalname.replace(/[^\w.\- ]/g, '_').slice(0, 120);
  const d = await query(`INSERT INTO seller_documents(application_id, storage_key, original_name, mime_type, size_bytes, sha256) VALUES ($1,$2,$3,$4,$5,$6)
      RETURNING id, original_name, mime_type, size_bytes, created_at`, [req.params.id, key, name, kind.mime, req.file.size, sha256(req.file.buffer)]);
  ok(res, d.rows[0], 201);
}));

sellersRouter.get('/admin/seller-applications', authenticate, requirePermission('seller:approve'),
  validate(paginationSchema.extend({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional() }), 'query'), ah(async (req, res) => {
    const { page, pageSize, status } = req.query as any;
    const total = (await query(`SELECT count(*)::int n FROM seller_applications WHERE ($1::text IS NULL OR status = $1)`, [status ?? null])).rows[0].n;
    const r = await query(`SELECT a.*, u.email, u.full_name, (SELECT json_agg(json_build_object('id', d.id, 'name', d.original_name, 'mime', d.mime_type, 'size', d.size_bytes))
        FROM seller_documents d WHERE d.application_id = a.id) AS documents
      FROM seller_applications a JOIN users u ON u.id = a.user_id WHERE ($1::text IS NULL OR a.status = $1) ORDER BY a.created_at DESC LIMIT $2 OFFSET $3`,
      [status ?? null, pageSize, (page - 1) * pageSize]);
    ok(res, r.rows, 200, pageMeta(page, pageSize, total));
  }));

sellersRouter.post('/admin/seller-applications/:id/decision', authenticate, requirePermission('seller:approve'),
  validate(z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(1000).optional(), commissionBps: z.number().int().min(0).max(5000).optional() })),
  ah(async (req, res) => {
    const out = await tx(async (c) => {
      const a = await query(`SELECT * FROM seller_applications WHERE id = $1 FOR UPDATE`, [req.params.id], c);
      const app = a.rows[0];
      if (!app) throw notFound('Application');
      if (app.status !== 'PENDING') throw conflict('ALREADY_DECIDED', `Application already ${app.status.toLowerCase()}`);
      const status = req.body.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      await query(`UPDATE seller_applications SET status = $2, reviewed_by = $3, review_note = $4, reviewed_at = now() WHERE id = $1`, [app.id, status, req.user!.id, req.body.note ?? null], c);
      let seller = null;
      if (status === 'APPROVED') {
        const s = await query(`INSERT INTO sellers(user_id, business_name, slug, commission_bps) VALUES ($1,$2,$3,$4) RETURNING *`,
          [app.user_id, app.business_name, `${slugify(app.business_name)}-${app.id.slice(0, 6)}`, req.body.commissionBps ?? config.PLATFORM_COMMISSION_BPS], c);
        await query(`UPDATE users SET role = 'SELLER' WHERE id = $1 AND role = 'CUSTOMER'`, [app.user_id], c);
        seller = s.rows[0];
      }
      await audit(c, req, `seller_application.${status.toLowerCase()}`, 'seller_application', app.id, { note: req.body.note });
      await notify(c, app.user_id, 'seller_decision', `Seller application ${status.toLowerCase()}`,
        status === 'APPROVED' ? 'Welcome aboard! Sign in again to open your seller dashboard.' : `Your application was not approved. ${req.body.note ?? ''}`, `seller_decision:${app.id}`);
      return { applicationId: app.id, status, seller };
    });
    ok(res, out);
  }));

sellersRouter.get('/seller/me', authenticate, requirePermission('catalog:write'), ah(async (req, res) => {
  const r = await query(`SELECT * FROM sellers WHERE id = $1`, [req.user!.sellerId]);
  if (!r.rows[0]) throw notFound('Seller');
  ok(res, r.rows[0]);
}));

sellersRouter.patch('/admin/sellers/:id', authenticate, requirePermission('seller:approve'),
  validate(z.object({ status: z.enum(['APPROVED', 'SUSPENDED']).optional(), commissionBps: z.number().int().min(0).max(5000).optional() })), ah(async (req, res) => {
    const out = await tx(async (c) => {
      const r = await query(`UPDATE sellers SET status = COALESCE($2,status), commission_bps = COALESCE($3, commission_bps) WHERE id = $1 RETURNING *`,
        [req.params.id, req.body.status ?? null, req.body.commissionBps ?? null], c);
      if (!r.rows[0]) throw notFound('Seller');
      await audit(c, req, 'seller.update', 'seller', req.params.id, req.body);
      return r.rows[0];
    });
    ok(res, out);
  }));

sellersRouter.get('/admin/sellers', authenticate, requirePermission('seller:approve'), ah(async (_req, res) => {
  const r = await query(`SELECT s.*, u.email, (SELECT count(*) FROM products p WHERE p.seller_id = s.id AND p.deleted_at IS NULL)::int AS products,
      COALESCE((SELECT sum(oi.line_total_minor) FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.seller_id = s.id AND o.paid_at IS NOT NULL),0)::bigint AS gmv_minor
    FROM sellers s JOIN users u ON u.id = s.user_id ORDER BY gmv_minor DESC`);
  ok(res, r.rows);
}));
