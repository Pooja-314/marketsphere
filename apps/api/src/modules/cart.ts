import { Router } from 'express';
import { z } from 'zod';
import { cartItemSchema, cartQtySchema } from '@marketsphere/shared';
import { query, tx } from '../lib/db.js';
import { ah, ok } from '../lib/http.js';
import { notFound, unprocessable } from '../lib/errors.js';
import { validate } from '../middleware/validate.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { quote } from '../services/orders.js';

export const cartRouter = Router();
cartRouter.use('/cart', authenticate, requirePermission('cart:use'));

async function activeCartId(c: any, userId: string) {
  // Serialize active-cart lookup, revival, and creation per user within the transaction.
  await query(`SELECT pg_advisory_xact_lock(hashtext('cart:' || $1))`, [userId], c);
  const r = await query(`SELECT id FROM carts WHERE user_id = $1 AND status = 'ACTIVE' FOR UPDATE`, [userId], c);
  if (r.rows[0]) return r.rows[0].id as string;
  // Revive the most recent abandoned cart so the customer keeps their items.
  const revived = await query(`UPDATE carts SET status = 'ACTIVE', updated_at = now() WHERE id = (SELECT id FROM carts WHERE user_id = $1 AND status = 'ABANDONED' ORDER BY updated_at DESC LIMIT 1 FOR UPDATE) RETURNING id`, [userId], c);
  if (revived.rows[0]) return revived.rows[0].id as string;
  const n = await query(`INSERT INTO carts(user_id) VALUES ($1) ON CONFLICT (user_id) WHERE status = 'ACTIVE' DO UPDATE SET updated_at = now() RETURNING id`, [userId], c);
  return n.rows[0].id as string;
}

async function validateCartStock(
  c: any,
  variantId: string,
  targetQuantity: number
) {
  // Lock inventory rows to prevent concurrent stock updates
  // from bypassing the validation.
  await query(
    `SELECT variant_id, warehouse_id
    FROM inventory
    WHERE variant_id = $1
    ORDER BY warehouse_id
    FOR UPDATE`,
    [variantId],
    c
  );

  // Calculate available stock across all warehouses.
  const stock = await query(
    `SELECT COALESCE(SUM(on_hand - reserved), 0)::int AS available
     FROM inventory
     WHERE variant_id = $1`,
    [variantId],
    c
  );

  const available = stock.rows[0].available;

  if (targetQuantity > available) {
    throw unprocessable(
      'INSUFFICIENT_STOCK',
      `Only ${available} units are currently available.`
    );
  }
}

async function cartView(userId: string) {
  const r = await query(`SELECT ci.variant_id, ci.quantity, v.sku, v.name AS variant_name, v.price_minor, p.id AS product_id, p.title, s.business_name AS seller_name,
      COALESCE((SELECT sum(on_hand - reserved) FROM inventory WHERE variant_id = v.id),0)::int AS available,
      (SELECT url FROM product_images WHERE product_id = p.id ORDER BY position LIMIT 1) AS image_url
    FROM carts c JOIN cart_items ci ON ci.cart_id = c.id JOIN product_variants v ON v.id = ci.variant_id JOIN products p ON p.id = v.product_id JOIN sellers s ON s.id = p.seller_id
    WHERE c.user_id = $1 AND c.status = 'ACTIVE' ORDER BY ci.added_at`, [userId]);
  const items = r.rows.map((i) => ({ ...i, lineTotalMinor: i.price_minor * i.quantity, stockWarning: i.available < i.quantity ? `Only ${Math.max(0, i.available)} left` : null }));
  return { items, subtotalMinor: items.reduce((a, i) => a + i.lineTotalMinor, 0), itemCount: items.reduce((a, i) => a + i.quantity, 0) };
}

cartRouter.get('/cart', ah(async (req, res) => ok(res, await cartView(req.user!.id))));

cartRouter.post('/cart/items', validate(cartItemSchema), ah(async (req, res) => {
  await tx(async (c) => {
    const v = await query(`SELECT v.id FROM product_variants v JOIN products p ON p.id = v.product_id JOIN sellers s ON s.id = p.seller_id
      WHERE v.id = $1 AND v.is_active AND p.status = 'ACTIVE' AND p.deleted_at IS NULL AND s.status = 'APPROVED'`, [req.body.variantId], c);
    if (!v.rows[0]) throw notFound('Product variant');
    const cartId = await activeCartId(c, req.user!.id);
    await query(
      `SELECT id FROM carts WHERE id = $1 FOR UPDATE`,
      [cartId],
      c
    );
    const existing = await query(
      `SELECT quantity
      FROM cart_items
      WHERE cart_id = $1 AND variant_id = $2`,
      [cartId, req.body.variantId],
      c
    );

    const currentQuantity = existing.rows[0]?.quantity ?? 0;

    const targetQuantity = currentQuantity + req.body.quantity;

    await validateCartStock(
      c,
      req.body.variantId,
      targetQuantity
    );
    const u = await query(`INSERT INTO cart_items(cart_id, variant_id, quantity) VALUES ($1,$2,$3)
        ON CONFLICT (cart_id, variant_id) DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity RETURNING quantity`, [cartId, req.body.variantId, req.body.quantity], c)
      .catch((e) => { if (e.code === '23514') throw unprocessable('QUANTITY_LIMIT', 'Maximum 20 units per item'); throw e; });
    await query(`UPDATE carts SET updated_at = now() WHERE id = $1`, [cartId], c);
    const p = await query(`SELECT product_id FROM product_variants WHERE id = $1`, [req.body.variantId], c);
    await query(`INSERT INTO product_events(user_id, product_id, event_type) VALUES ($1,$2,'CART')`, [req.user!.id, p.rows[0].product_id], c);
    return u.rows[0];
  });
  ok(res, await cartView(req.user!.id), 201);
}));

cartRouter.patch('/cart/items/:variantId', validate(cartQtySchema), ah(async (req, res) => {
  await tx(async (c) => {
    const cartId = await activeCartId(c, req.user!.id);
    await query(
      `SELECT id FROM carts WHERE id = $1 FOR UPDATE`,
      [cartId],
      c
    );
    if (req.body.quantity === 0) await query(`DELETE FROM cart_items WHERE cart_id = $1 AND variant_id = $2`, [cartId, req.params.variantId], c);
    else {
      const existing = await query(
        `SELECT quantity
        FROM cart_items
        WHERE cart_id = $1 AND variant_id = $2`,
        [cartId, req.params.variantId],
        c
      );

      if (!existing.rowCount) {
        throw notFound('Cart item');
      }

      await validateCartStock(
        c,
        req.params.variantId,
        req.body.quantity
      );

      await query(
        `UPDATE cart_items
        SET quantity = $3
        WHERE cart_id = $1 AND variant_id = $2`,
        [cartId, req.params.variantId, req.body.quantity],
        c
      );
    }
    await query(`UPDATE carts SET updated_at = now() WHERE id = $1`, [cartId], c);
  });
  ok(res, await cartView(req.user!.id));
}));

cartRouter.delete('/cart/items/:variantId', ah(async (req, res) => {
  await tx(async (c) => {
    const cart = await query(`SELECT id FROM carts WHERE user_id = $1 AND status = 'ACTIVE' FOR UPDATE`, [req.user!.id], c);
    if (!cart.rows[0]) return;
    await query(`DELETE FROM cart_items WHERE cart_id = $1 AND variant_id = $2`, [cart.rows[0].id, req.params.variantId], c);
    await query(`UPDATE carts SET updated_at = now() WHERE id = $1`, [cart.rows[0].id], c);
  });
  ok(res, await cartView(req.user!.id));
}));

cartRouter.post('/cart/quote', validate(z.object({ country: z.string().trim().length(2).toUpperCase(), couponCode: z.string().trim().toUpperCase().max(40).optional() })),
  ah(async (req, res) => ok(res, await quote(req.user!.id, req.body.country, req.body.couponCode))));
