import { Router } from 'express';
import { z } from 'zod';
import { reviewSchema } from '@marketsphere/shared';
import { query, tx } from '../lib/db.js';
import { ah, ok } from '../lib/http.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { validate } from '../middleware/validate.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { audit } from '../lib/audit.js';

export const reviewsRouter = Router();

async function refreshRating(c: any, productId: string) {
  await query(`UPDATE products SET rating_avg = COALESCE((SELECT round(avg(rating)::numeric, 2) FROM reviews WHERE product_id = $1 AND status = 'PUBLISHED'),0),
    rating_count = (SELECT count(*) FROM reviews WHERE product_id = $1 AND status = 'PUBLISHED') WHERE id = $1`, [productId], c);
}

/** Verified-purchase reviews only: the customer must own a delivered order line for the product. One review per product. */
reviewsRouter.post('/reviews', authenticate, requirePermission('review:write'), validate(reviewSchema), ah(async (req, res) => {
  const r = await tx(async (c) => {
    const line = await query(`SELECT oi.id FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.customer_id = $1 AND oi.product_id = $2 AND o.status IN ('DELIVERED','RETURN_REQUESTED','PARTIALLY_REFUNDED') LIMIT 1`, [req.user!.id, req.body.productId], c);
    if (!line.rows[0]) throw unprocessable('NOT_VERIFIED_PURCHASE', 'You can review products from delivered orders only');
    const ins = await query(`INSERT INTO reviews(product_id, customer_id, order_item_id, rating, title, body) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (product_id, customer_id) DO NOTHING RETURNING *`, [req.body.productId, req.user!.id, line.rows[0].id, req.body.rating, req.body.title, req.body.body], c);
    if (!ins.rows[0]) throw conflict('ALREADY_REVIEWED', 'You have already reviewed this product');
    await refreshRating(c, req.body.productId);
    return ins.rows[0];
  });
  ok(res, r, 201);
}));

reviewsRouter.patch('/admin/reviews/:id', authenticate, requirePermission('review:moderate'), validate(z.object({ status: z.enum(['PUBLISHED', 'HIDDEN']) })), ah(async (req, res) => {
  const out = await tx(async (c) => {
    const r = await query(`UPDATE reviews SET status = $2 WHERE id = $1 RETURNING *`, [req.params.id, req.body.status], c);
    if (!r.rows[0]) throw notFound('Review');
    await refreshRating(c, r.rows[0].product_id);
    await audit(c, req, 'review.moderate', 'review', req.params.id, req.body);
    return r.rows[0];
  });
  ok(res, out);
}));
