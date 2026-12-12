import { Router } from 'express';
import multer from 'multer';
import { productCreateSchema } from '@marketsphere/shared';
import { config } from '../config.js';
import { query, tx } from '../lib/db.js';
import { ah, ok } from '../lib/http.js';
import { AppError, unprocessable } from '../lib/errors.js';
import { sha256 } from '../lib/password.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { audit } from '../lib/audit.js';
import { createProduct } from './catalog.js';
import { resilientFetch } from '../adapters/resilientFetch.js';

/**
 * Feed import: the Python feed engine (FastAPI) validates + normalizes rows deterministically; Express (catalog owner)
 * applies the valid rows in ONE transaction. Same file re-uploaded = same batch (idempotent by file hash).
 */
export const feedsRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });

feedsRouter.post('/seller/feeds/import', authenticate, requirePermission('catalog:write'), rateLimit({ name: 'feeds', windowSec: 60, max: 5 }), upload.single('file'), ah(async (req, res) => {
  const sellerId = req.user!.sellerId;
  if (!sellerId) throw unprocessable('SELLER_REQUIRED', 'Seller account required');
  if (!req.file) throw unprocessable('FILE_REQUIRED', 'Attach a CSV or JSON file in the "file" field');
  const hash = sha256(req.file.buffer);
  const prior = await query(`SELECT * FROM feed_batches WHERE seller_id = $1 AND file_hash = $2`, [sellerId, hash]);
  if (prior.rows[0]) return ok(res, { ...prior.rows[0], replayed: true });

  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(req.file.buffer)]), req.file.originalname.slice(0, 120));
  let report: any;
  try {
    const r = await resilientFetch(`${config.AI_SERVICE_URL}/v1/feeds/validate`, { method: 'POST', body: form, headers: { Authorization: `Bearer ${config.AI_SERVICE_TOKEN}`, 'X-Request-Id': String(req.id) }, timeoutMs: 20000, retries: 0 });
    report = await r.json();
    if (!r.ok) throw unprocessable(report?.error?.code ?? 'FEED_INVALID', report?.error?.message ?? 'Feed could not be parsed', report?.error?.details);
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError(503, 'FEED_SERVICE_UNAVAILABLE', 'The feed processing service is unavailable; please retry later. Manual product creation still works.');
  }
  const errors: any[] = [...report.errors];
  const batch = await tx(async (c) => {
    let created = 0, updated = 0;
    for (const p of report.products) {
      const parsed = productCreateSchema.safeParse(p);
      if (!parsed.success) { errors.push({ row: p.sourceRows?.[0] ?? null, sku: p.variants?.[0]?.sku, message: 'Failed catalog validation' }); continue; }
      const owners = await query(`SELECT v.sku, p.seller_id, v.id FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.sku = ANY($1::text[])`, [parsed.data.variants.map((v) => v.sku)], c);
      const foreign = owners.rows.find((o) => o.seller_id !== sellerId);
      if (foreign) { errors.push({ row: p.sourceRows?.[0] ?? null, sku: foreign.sku, message: 'SKU belongs to another seller' }); continue; }
      if (owners.rowCount) {
        for (const v of parsed.data.variants) {
          const u = await query(`UPDATE product_variants SET price_minor = $2, name = $3 WHERE sku = $1 AND price_minor IS DISTINCT FROM $2 RETURNING id`, [v.sku, v.priceMinor, v.name], c);
          updated += u.rowCount ?? 0;
        }
      } else { await createProduct(c, sellerId, parsed.data); created++; }
    }
    const invalid = Math.min(report.totalRows, report.invalidRows + (errors.length - report.errors.length));
    const b = await query(`INSERT INTO feed_batches(seller_id, file_name, file_hash, status, total_rows, valid_rows, invalid_rows, created_products, updated_variants, errors, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [sellerId, req.file!.originalname.slice(0, 120), hash, invalid === 0 ? 'COMPLETED' : (invalid === report.totalRows ? 'FAILED' : 'PARTIAL'),
        report.totalRows, report.totalRows - invalid, invalid, created, updated, JSON.stringify(errors.slice(0, 500)), req.user!.id], c);
    await audit(c, req, 'feed.import', 'feed_batch', b.rows[0].id, { created, updated, invalid });
    return b.rows[0];
  });
  ok(res, batch, 201);
}));

feedsRouter.get('/seller/feeds', authenticate, requirePermission('catalog:write'), ah(async (req, res) => {
  ok(res, (await query(`SELECT * FROM feed_batches WHERE seller_id = $1 ORDER BY created_at DESC LIMIT 50`, [req.user!.sellerId])).rows);
}));
