import { Router } from 'express';
import { couponSchema } from '@marketsphere/shared';
import { query, tx } from '../lib/db.js';
import { ah, ok } from '../lib/http.js';
import { conflict, notFound } from '../lib/errors.js';
import { validate } from '../middleware/validate.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { audit } from '../lib/audit.js';

export const couponsRouter = Router();
couponsRouter.use('/coupons', authenticate, requirePermission('coupon:manage'));

couponsRouter.get('/coupons', ah(async (req, res) => {
  const sellerId = req.user!.role === 'SELLER' ? req.user!.sellerId : null;
  ok(res, (await query(`SELECT * FROM coupons WHERE ($1::uuid IS NULL OR seller_id = $1) ORDER BY created_at DESC`, [sellerId])).rows);
}));

/** Sellers can only create coupons scoped to their own products; admins create marketplace-wide coupons. */
couponsRouter.post('/coupons', validate(couponSchema), ah(async (req, res) => {
  const b = req.body;
  const sellerId = req.user!.role === 'SELLER' ? req.user!.sellerId : null;
  const r = await tx(async (c) => {
    const ins = await query(`INSERT INTO coupons(code, type, value, min_subtotal_minor, max_redemptions, per_user_limit, seller_id, starts_at, ends_at, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8, now()),$9,$10) RETURNING *`,
      [b.code, b.type, b.value, b.minSubtotalMinor, b.maxRedemptions ?? null, b.perUserLimit, sellerId, b.startsAt ?? null, b.endsAt ?? null, req.user!.id], c)
      .catch((e) => { if (e.code === '23505') throw conflict('COUPON_EXISTS', 'Coupon code already exists'); throw e; });
    await audit(c, req, 'coupon.create', 'coupon', ins.rows[0].id, { code: b.code });
    return ins.rows[0];
  });
  ok(res, r, 201);
}));

couponsRouter.post('/coupons/:id/deactivate', ah(async (req, res) => {
  const sellerId = req.user!.role === 'SELLER' ? req.user!.sellerId : null;
  const r = await query(`UPDATE coupons SET is_active = false WHERE id = $1 AND ($2::uuid IS NULL OR seller_id = $2) RETURNING *`, [req.params.id, sellerId]);
  if (!r.rows[0]) throw notFound('Coupon');
  ok(res, r.rows[0]);
}));
