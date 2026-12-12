import { Router } from 'express';
import { z } from 'zod';
import { productQuerySchema, productCreateSchema, productUpdateSchema, variantInputSchema, paginationSchema } from '@marketsphere/shared';
import { query, tx } from '../lib/db.js';
import { ah, ok, pageMeta } from '../lib/http.js';
import { forbidden, notFound, unprocessable } from '../lib/errors.js';
import { slugify } from '../lib/slug.js';
import { validate } from '../middleware/validate.js';
import { authenticate, optionalAuth, requirePermission } from '../middleware/auth.js';
import { audit } from '../lib/audit.js';
import { emit } from '../lib/outbox.js';

export const catalogRouter = Router();

const SORTS: Record<string, string> = {
  newest: 'p.created_at DESC', price_asc: 'min_price ASC', price_desc: 'min_price DESC', rating: 'p.rating_avg DESC, p.rating_count DESC'
};

catalogRouter.get('/categories', ah(async (_req, res) => {
  const r = await query(`SELECT c.id, c.slug, c.name, c.parent_id,
      (SELECT count(*) FROM products p WHERE p.category_id = c.id AND p.status = 'ACTIVE' AND p.deleted_at IS NULL)::int AS product_count
    FROM categories c ORDER BY c.name`);
  ok(res, r.rows);
}));

/** Public product search: full-text (tsvector) + trigram fallback, filters, sorting, pagination. One query, no N+1. */
catalogRouter.get('/products', validate(productQuerySchema, 'query'), ah(async (req, res) => {
  const q = req.query as unknown as z.infer<typeof productQuerySchema>;
  const where = [`p.status = 'ACTIVE'`, `p.deleted_at IS NULL`, `s.status = 'APPROVED'`];
  const params: unknown[] = [];
  const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  if (q.q) { params.push(q.q); where.push(`(p.search_tsv @@ websearch_to_tsquery('simple', $${params.length}) OR p.title ILIKE '%' || $${params.length} || '%')`); }
  if (q.category) add(`c.slug = ?`, q.category);
  if (q.sellerId) add(`p.seller_id = ?`, q.sellerId);
  if (q.minPrice !== undefined) add(`v.min_price >= ?`, q.minPrice);
  if (q.maxPrice !== undefined) add(`v.min_price <= ?`, q.maxPrice);
  if (q.inStock === 'true') where.push(`COALESCE(st.available,0) > 0`);
  const base = `FROM products p JOIN sellers s ON s.id = p.seller_id JOIN categories c ON c.id = p.category_id
    JOIN LATERAL (SELECT min(price_minor) AS min_price, max(compare_at_minor) AS compare_at FROM product_variants WHERE product_id = p.id AND is_active) v ON true
    LEFT JOIN LATERAL (SELECT sum(i.on_hand - i.reserved)::int AS available FROM inventory i JOIN product_variants pv ON pv.id = i.variant_id WHERE pv.product_id = p.id) st ON true
    WHERE ${where.join(' AND ')}`;
  const total = (await query<{ n: number }>(`SELECT count(*)::int AS n ${base}`, params)).rows[0].n;
  params.push(q.pageSize, (q.page - 1) * q.pageSize);
  const rows = await query(`SELECT p.id, p.title, p.slug, p.brand, p.rating_avg, p.rating_count, c.slug AS category, c.name AS category_name,
      s.id AS seller_id, s.business_name AS seller_name, v.min_price AS price_minor, v.compare_at AS compare_at_minor, COALESCE(st.available,0) AS available,
      (SELECT url FROM product_images WHERE product_id = p.id ORDER BY position LIMIT 1) AS image_url
    ${base} ORDER BY ${SORTS[q.sort]}, p.id LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
  ok(res, rows.rows, 200, pageMeta(q.page, q.pageSize, total));
}));

catalogRouter.get('/products/:id', optionalAuth, ah(async (req, res) => {
  const p = await query(`SELECT p.*, c.slug AS category, c.name AS category_name, s.business_name AS seller_name, s.status AS seller_status
    FROM products p JOIN categories c ON c.id = p.category_id JOIN sellers s ON s.id = p.seller_id
    WHERE p.id = $1 AND p.deleted_at IS NULL`, [req.params.id]);
  const prod = p.rows[0];
  const isOwner = req.user?.sellerId && req.user.sellerId === prod?.seller_id;
  if (!prod || ((prod.status !== 'ACTIVE' || prod.seller_status !== 'APPROVED') && !isOwner && req.user?.role !== 'ADMIN')) throw notFound('Product');
  const [variants, images] = await Promise.all([
    query(`SELECT v.id, v.sku, v.name, v.price_minor, v.compare_at_minor, v.attributes, v.is_active,
        COALESCE((SELECT sum(on_hand - reserved) FROM inventory WHERE variant_id = v.id),0)::int AS available
      FROM product_variants v WHERE v.product_id = $1 ORDER BY v.price_minor`, [prod.id]),
    query(`SELECT url, alt FROM product_images WHERE product_id = $1 ORDER BY position`, [prod.id])
  ]);
  if (req.user?.role === 'CUSTOMER') await query(`INSERT INTO product_events(user_id, product_id, event_type) VALUES ($1,$2,'VIEW')`, [req.user.id, prod.id]);
  const { search_tsv: _t, ...rest } = prod;
  ok(res, { ...rest, variants: variants.rows, images: images.rows });
}));

catalogRouter.get('/products/:id/reviews', validate(paginationSchema, 'query'), ah(async (req, res) => {
  const { page, pageSize } = req.query as any;
  const r = await query(`SELECT r.id, r.rating, r.title, r.body, r.created_at, split_part(u.full_name,' ',1) AS author
    FROM reviews r JOIN users u ON u.id = r.customer_id WHERE r.product_id = $1 AND r.status = 'PUBLISHED' ORDER BY r.created_at DESC LIMIT $2 OFFSET $3`,
    [req.params.id, pageSize, (page - 1) * pageSize]);
  ok(res, r.rows);
}));

// ---------- Seller catalog management (ownership enforced on every query) ----------
const sellerOnly = [authenticate, requirePermission('catalog:write')];
const mySellerId = (req: any) => { if (!req.user.sellerId) throw forbidden('Seller account required'); return req.user.sellerId as string; };

catalogRouter.get('/seller/products', ...sellerOnly, validate(paginationSchema, 'query'), ah(async (req, res) => {
  const sellerId = mySellerId(req);
  const { page, pageSize } = req.query as any;
  const total = (await query(`SELECT count(*)::int n FROM products WHERE seller_id = $1 AND deleted_at IS NULL`, [sellerId])).rows[0].n;
  const r = await query(`SELECT p.id, p.title, p.status, p.rating_avg, p.created_at, c.name AS category_name,
      (SELECT json_agg(json_build_object('id', v.id, 'sku', v.sku, 'name', v.name, 'priceMinor', v.price_minor,
         'onHand', COALESCE((SELECT sum(on_hand) FROM inventory WHERE variant_id = v.id),0),
         'reserved', COALESCE((SELECT sum(reserved) FROM inventory WHERE variant_id = v.id),0)) ORDER BY v.sku) FROM product_variants v WHERE v.product_id = p.id) AS variants
    FROM products p JOIN categories c ON c.id = p.category_id WHERE p.seller_id = $1 AND p.deleted_at IS NULL ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`,
    [sellerId, pageSize, (page - 1) * pageSize]);
  ok(res, r.rows, 200, pageMeta(page, pageSize, total));
}));

export async function createProduct(c: any, sellerId: string, body: z.infer<typeof productCreateSchema>) {
  const cat = await query(`SELECT id FROM categories WHERE slug = $1`, [body.categorySlug], c);
  if (!cat.rows[0]) throw unprocessable('UNKNOWN_CATEGORY', `Category '${body.categorySlug}' does not exist`);
  let slug = slugify(body.title);
  const taken = await query(`SELECT 1 FROM products WHERE seller_id = $1 AND slug = $2`, [sellerId, slug], c);
  if (taken.rowCount) slug = `${slug}-${Date.now().toString(36)}`;
  const p = await query(`INSERT INTO products(seller_id, category_id, title, slug, description, brand) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [sellerId, cat.rows[0].id, body.title, slug, body.description, body.brand ?? null], c);
  for (const v of body.variants)
    await query(`INSERT INTO product_variants(product_id, sku, name, price_minor, compare_at_minor, attributes) VALUES ($1,$2,$3,$4,$5,$6)`,
      [p.rows[0].id, v.sku, v.name, v.priceMinor, v.compareAtMinor ?? null, v.attributes], c);
  if (body.imageUrl) await query(`INSERT INTO product_images(product_id, url, alt) VALUES ($1,$2,$3)`, [p.rows[0].id, body.imageUrl, body.title], c);
  await emit(c, 'product.changed', { productId: p.rows[0].id }, `product.changed:${p.rows[0].id}:${Date.now()}`);
  return p.rows[0];
}

catalogRouter.post('/seller/products', ...sellerOnly, validate(productCreateSchema), ah(async (req, res) => {
  const sellerId = mySellerId(req);
  const prod = await tx(async (c) => { const p = await createProduct(c, sellerId, req.body); await audit(c, req, 'product.create', 'product', p.id); return p; });
  ok(res, prod, 201);
}));

async function ownedProduct(c: any, productId: string, req: any) {
  const r = await query(`SELECT * FROM products WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [productId], c);
  // Not-found for other sellers' products: avoids confirming the resource exists (no IDOR oracle).
  if (!r.rows[0] || (req.user.role !== 'ADMIN' && r.rows[0].seller_id !== req.user.sellerId)) throw notFound('Product');
  return r.rows[0];
}

catalogRouter.patch('/seller/products/:id', ...sellerOnly, validate(productUpdateSchema), ah(async (req, res) => {
  const out = await tx(async (c) => {
    const p = await ownedProduct(c, req.params.id, req);
    if (p.status === 'BLOCKED' && req.user!.role !== 'ADMIN') throw forbidden('Product is blocked by moderation');
    const b = req.body;
    const r = await query(`UPDATE products SET title = COALESCE($2,title), description = COALESCE($3,description), brand = COALESCE($4,brand), status = COALESCE($5,status)
      WHERE id = $1 RETURNING *`, [p.id, b.title ?? null, b.description ?? null, b.brand ?? null, b.status ?? null], c);
    await audit(c, req, 'product.update', 'product', p.id, { fields: Object.keys(b) });
    await emit(c, 'product.changed', { productId: p.id }, `product.changed:${p.id}:${Date.now()}`);
    const { search_tsv: _t, ...rest } = r.rows[0];
    return rest;
  });
  ok(res, out);
}));

catalogRouter.post('/seller/products/:id/variants', ...sellerOnly, validate(variantInputSchema), ah(async (req, res) => {
  const v = await tx(async (c) => {
    const p = await ownedProduct(c, req.params.id, req);
    const r = await query(`INSERT INTO product_variants(product_id, sku, name, price_minor, compare_at_minor, attributes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [p.id, req.body.sku, req.body.name, req.body.priceMinor, req.body.compareAtMinor ?? null, req.body.attributes], c);
    await audit(c, req, 'variant.create', 'variant', r.rows[0].id);
    return r.rows[0];
  });
  ok(res, v, 201);
}));

catalogRouter.patch('/seller/variants/:id', ...sellerOnly, validate(z.object({ priceMinor: z.number().int().positive().optional(), isActive: z.boolean().optional() })), ah(async (req, res) => {
  const v = await tx(async (c) => {
    const r = await query(`SELECT v.*, p.seller_id FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = $1 FOR UPDATE OF v`, [req.params.id], c);
    if (!r.rows[0] || (req.user!.role !== 'ADMIN' && r.rows[0].seller_id !== req.user!.sellerId)) throw notFound('Variant');
    const u = await query(`UPDATE product_variants SET price_minor = COALESCE($2, price_minor), is_active = COALESCE($3, is_active) WHERE id = $1 RETURNING *`,
      [req.params.id, req.body.priceMinor ?? null, req.body.isActive ?? null], c);
    await audit(c, req, 'variant.update', 'variant', req.params.id, { from: r.rows[0].price_minor, to: req.body.priceMinor });
    return u.rows[0];
  });
  ok(res, v);
}));

catalogRouter.delete('/seller/products/:id', ...sellerOnly, ah(async (req, res) => {
  await tx(async (c) => {
    const p = await ownedProduct(c, req.params.id, req);
    await query(`UPDATE products SET deleted_at = now(), status = 'ARCHIVED' WHERE id = $1`, [p.id], c); // soft delete keeps order history intact
    await audit(c, req, 'product.delete', 'product', p.id);
  });
  ok(res, { deleted: true });
}));

catalogRouter.patch('/admin/products/:id/moderation', authenticate, requirePermission('catalog:moderate'),
  validate(z.object({ status: z.enum(['ACTIVE', 'BLOCKED']), reason: z.string().trim().min(3).max(500) })), ah(async (req, res) => {
    const out = await tx(async (c) => {
      const r = await query(`UPDATE products SET status = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING id, title, status`, [req.params.id, req.body.status], c);
      if (!r.rows[0]) throw notFound('Product');
      await audit(c, req, 'product.moderate', 'product', req.params.id, { status: req.body.status, reason: req.body.reason });
      return r.rows[0];
    });
    ok(res, out);
  }));
