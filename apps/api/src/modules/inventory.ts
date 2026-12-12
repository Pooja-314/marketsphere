import { Router } from 'express';
import { z } from 'zod';
import { stockAdjustSchema, paginationSchema } from '@marketsphere/shared';
import { query, tx } from '../lib/db.js';
import { ah, ok, pageMeta } from '../lib/http.js';
import { notFound } from '../lib/errors.js';
import { validate } from '../middleware/validate.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { idempotencyKey } from '../middleware/idempotency.js';
import { audit } from '../lib/audit.js';
import { adjustStock } from '../services/inventory.js';

export const inventoryRouter = Router();
inventoryRouter.use(['/inventory', '/warehouses'], authenticate, requirePermission('inventory:read'));

inventoryRouter.get('/warehouses', ah(async (_req, res) => {
  ok(res, (await query(`SELECT id, code, name, city, is_active FROM warehouses ORDER BY code`)).rows);
}));

/** Sellers see only their own SKUs; warehouse/admin see everything. */
inventoryRouter.get('/inventory', validate(paginationSchema.extend({ lowStock: z.enum(['true', 'false']).optional(), q: z.string().trim().max(60).optional(), warehouseId: z.string().uuid().optional() }), 'query'), ah(async (req, res) => {
  const { page, pageSize, lowStock, q, warehouseId } = req.query as any;
  const sellerId = req.user!.role === 'SELLER' ? req.user!.sellerId : null;
  const params = [sellerId, lowStock === 'true', q ?? null, warehouseId ?? null];
  const where = `WHERE ($1::uuid IS NULL OR p.seller_id = $1) AND (NOT $2 OR i.on_hand - i.reserved <= i.low_stock_threshold)
    AND ($3::text IS NULL OR v.sku ILIKE '%' || $3 || '%' OR p.title ILIKE '%' || $3 || '%') AND ($4::uuid IS NULL OR i.warehouse_id = $4) AND p.deleted_at IS NULL`;
  const from = `FROM inventory i JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id JOIN warehouses w ON w.id = i.warehouse_id`;
  const total = (await query(`SELECT count(*)::int n ${from} ${where}`, params)).rows[0].n;
  const r = await query(`SELECT i.variant_id, i.warehouse_id, w.code AS warehouse_code, v.sku, v.name AS variant_name, p.title, p.seller_id,
      i.on_hand, i.reserved, (i.on_hand - i.reserved) AS available, i.low_stock_threshold, (i.on_hand - i.reserved <= i.low_stock_threshold) AS low_stock, i.updated_at
    ${from} ${where} ORDER BY (i.on_hand - i.reserved) ASC, v.sku LIMIT $5 OFFSET $6`, [...params, pageSize, (page - 1) * pageSize]);
  ok(res, r.rows, 200, pageMeta(page, pageSize, total));
}));

inventoryRouter.post('/inventory/adjustments', requirePermission('inventory:adjust'), validate(stockAdjustSchema), ah(async (req, res) => {
  const key = idempotencyKey(req);
  const out = await tx(async (c) => {
    if (req.user!.role === 'SELLER') {
      const own = await query(`SELECT 1 FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = $1 AND p.seller_id = $2`, [req.body.variantId, req.user!.sellerId], c);
      if (!own.rowCount) throw notFound('Variant');
    }
    const r = await adjustStock(c, { ...req.body, actorId: req.user!.id, key: `adj:${req.user!.id}:${key}` });
    if (!r.duplicate) await audit(c, req, 'inventory.adjust', 'variant', req.body.variantId, { warehouseId: req.body.warehouseId, delta: req.body.delta, reason: req.body.reason });
    return r;
  });
  ok(res, out, out.duplicate ? 200 : 201);
}));

inventoryRouter.get('/inventory/ledger', validate(paginationSchema.extend({ variantId: z.string().uuid().optional() }), 'query'), ah(async (req, res) => {
  const { page, pageSize, variantId } = req.query as any;
  const sellerId = req.user!.role === 'SELLER' ? req.user!.sellerId : null;
  const r = await query(`SELECT l.id, l.movement, l.on_hand_delta, l.reserved_delta, l.on_hand_after, l.reserved_after, l.reference_type, l.reference_id, l.created_at,
      v.sku, w.code AS warehouse_code
    FROM stock_ledger l JOIN product_variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id JOIN warehouses w ON w.id = l.warehouse_id
    WHERE ($1::uuid IS NULL OR l.variant_id = $1) AND ($2::uuid IS NULL OR p.seller_id = $2) ORDER BY l.id DESC LIMIT $3 OFFSET $4`,
    [variantId ?? null, sellerId, pageSize, (page - 1) * pageSize]);
  ok(res, r.rows);
}));

inventoryRouter.get('/inventory/reservations', validate(paginationSchema.extend({ status: z.enum(['ACTIVE', 'COMMITTED', 'RELEASED', 'EXPIRED']).default('ACTIVE') }), 'query'), ah(async (req, res) => {
  const { page, pageSize, status } = req.query as any;
  const sellerId = req.user!.role === 'SELLER' ? req.user!.sellerId : null;
  const r = await query(`SELECT r.id, r.quantity, r.status, r.expires_at, r.created_at, v.sku, w.code AS warehouse_code, o.order_number
    FROM inventory_reservations r JOIN product_variants v ON v.id = r.variant_id JOIN products p ON p.id = v.product_id
    JOIN warehouses w ON w.id = r.warehouse_id JOIN orders o ON o.id = r.order_id
    WHERE r.status = $1 AND ($2::uuid IS NULL OR p.seller_id = $2) ORDER BY r.expires_at LIMIT $3 OFFSET $4`, [status, sellerId, pageSize, (page - 1) * pageSize]);
  ok(res, r.rows);
}));
