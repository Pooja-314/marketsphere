import { Router, type Request, type Response } from 'express';
import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { assistantMessageSchema } from '@marketsphere/shared';
import { config } from '../config.js';
import { query } from '../lib/db.js';
import { ah, ok } from '../lib/http.js';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { inc } from '../lib/metrics.js';
import { validate } from '../middleware/validate.js';
import { authenticate, optionalAuth, requirePermission } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { resilientFetch } from '../adapters/resilientFetch.js';

/**
 * Express is the only public entry point for AI features. It authenticates the user, checks feature flags and
 * rate limits, then calls the internal FastAPI service with:
 *   - Authorization: service token (never exposed to browsers)
 *   - X-User-Context + HMAC signature (identity the AI service uses for retrieval scoping)
 *   - X-User-Token: the user's own access token, so agent tools call back into Express under the SAME RBAC.
 * Core commerce never depends on this module: if the AI service is down, these routes degrade with 503/fallbacks.
 */
export const aiRouter = Router();

export async function flagEnabled(key: string) {
  if (!config.AI_FEATURES_ENABLED) return false;
  const r = await query<{ enabled: boolean }>(`SELECT enabled FROM feature_flags WHERE key = $1`, [key]);
  return r.rows[0]?.enabled ?? false;
}

function aiHeaders(req: Request) {
  const ctx = Buffer.from(JSON.stringify({ id: req.user?.id ?? null, role: req.user?.role ?? 'ANONYMOUS', sellerId: req.user?.sellerId ?? null, ts: Date.now() })).toString('base64url');
  return {
    Authorization: `Bearer ${config.AI_SERVICE_TOKEN}`,
    'X-User-Context': ctx,
    'X-Context-Signature': createHmac('sha256', config.AI_SERVICE_TOKEN).update(ctx).digest('hex'),
    ...(req.user ? { 'X-User-Token': req.user.token } : {}),
    'X-Request-Id': String(req.id),
    'Content-Type': 'application/json'
  };
}

async function forward(req: Request, res: Response, path: string, method = 'GET', body?: unknown, timeoutMs = 15000) {
  try {
    const r = await resilientFetch(`${config.AI_SERVICE_URL}${path}`, { method, headers: aiHeaders(req), body: body ? JSON.stringify(body) : undefined, timeoutMs, retries: method === 'GET' ? 2 : 0 });
    const json = await r.json().catch(() => ({}));
    res.status(r.status).json(json);
  } catch (err) {
    inc('ms_ai_upstream_failures_total', { path: path.split('/')[1] ?? 'root' });
    logger.warn({ err: (err as Error).message, path, requestId: req.id }, 'ai service unavailable');
    throw new AppError(503, 'AI_UNAVAILABLE', 'The AI assistant is temporarily unavailable. All store features keep working normally.');
  }
}

const requireFlag = (key: string) => ah(async (_req, _res, next) => {
  if (!(await flagEnabled(key))) throw new AppError(503, 'AI_DISABLED', 'This AI feature is currently turned off. All store features keep working normally.');
  next();
});
const aiLimiter = rateLimit({ name: 'ai', windowSec: 60, max: 20 });

/** Streaming chat (Server-Sent Events). Client cancellation aborts the upstream request. */
aiRouter.post('/ai/assistant/chat', authenticate, requirePermission('ai:assistant'), aiLimiter, requireFlag('ai.assistant'), validate(assistantMessageSchema), ah(async (req, res) => {
  const ac = new AbortController();
  req.on('close', () => ac.abort());
  let upstream: globalThis.Response;
  try {
    upstream = await fetch(`${config.AI_SERVICE_URL}/v1/assistant/chat`, { method: 'POST', headers: aiHeaders(req), body: JSON.stringify(req.body), signal: AbortSignal.any([ac.signal, AbortSignal.timeout(30000)]) });
  } catch {
    throw new AppError(503, 'AI_UNAVAILABLE', 'The AI assistant is temporarily unavailable. All store features keep working normally.');
  }
  if (!upstream.ok || !upstream.body) { res.status(upstream.status).json(await upstream.json().catch(() => ({ error: { code: 'AI_ERROR', message: 'Assistant error' } }))); return; }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const reader = upstream.body.getReader();
  try {
    for (;;) { const { done, value } = await reader.read(); if (done) break; res.write(Buffer.from(value)); }
  } catch { /* client aborted */ } finally { res.end(); }
}));

aiRouter.get('/ai/conversations', authenticate, requireFlag('ai.assistant'), ah(async (req, res) => forward(req, res, '/v1/assistant/conversations')));
aiRouter.get('/ai/conversations/:id', authenticate, requireFlag('ai.assistant'), ah(async (req, res) => forward(req, res, `/v1/assistant/conversations/${encodeURIComponent(req.params.id)}`)));
aiRouter.post('/ai/messages/:id/feedback', authenticate, validate(z.object({ rating: z.union([z.literal(1), z.literal(-1)]), correction: z.string().trim().max(1000).optional() })),
  ah(async (req, res) => forward(req, res, `/v1/assistant/messages/${encodeURIComponent(req.params.id)}/feedback`, 'POST', req.body)));

aiRouter.post('/ai/agent/runs', authenticate, requirePermission('ai:assistant'), aiLimiter, requireFlag('ai.agent'),
  validate(z.object({ goal: z.string().trim().min(5).max(500), orderNumber: z.string().trim().max(20).optional() })), ah(async (req, res) => forward(req, res, '/v1/agent/runs', 'POST', req.body, 30000)));
aiRouter.get('/ai/agent/runs/:id', authenticate, ah(async (req, res) => forward(req, res, `/v1/agent/runs/${encodeURIComponent(req.params.id)}`)));
aiRouter.post('/ai/agent/runs/:id/confirm', authenticate, requireFlag('ai.agent'), validate(z.object({ approvalId: z.string().uuid(), decision: z.enum(['APPROVE', 'REJECT']), note: z.string().max(300).optional() })),
  ah(async (req, res) => forward(req, res, `/v1/agent/runs/${encodeURIComponent(req.params.id)}/decision`, 'POST', req.body, 30000)));
aiRouter.get('/ai/approvals', authenticate, requirePermission('ai:approve'), ah(async (req, res) => forward(req, res, '/v1/agent/approvals?status=PENDING')));

/** Recommendations with a deterministic SQL fallback (popularity) when the AI service or flag is off. */
aiRouter.get('/recommendations', optionalAuth, validate(z.object({ productId: z.string().uuid().optional(), category: z.string().max(80).optional(), limit: z.coerce.number().int().min(1).max(24).default(8) }), 'query'), ah(async (req, res) => {
  const { productId, category, limit } = req.query as any;
  if (await flagEnabled('ai.recommendations')) {
    const qs = new URLSearchParams({ limit: String(limit), ...(productId ? { product_id: productId } : {}), ...(category ? { category } : {}), ...(req.user?.role === 'CUSTOMER' ? { user_id: req.user.id } : {}) });
    try {
      const r = await resilientFetch(`${config.AI_SERVICE_URL}/v1/recommendations?${qs}`, { headers: aiHeaders(req), timeoutMs: 2500, retries: 1 });
      if (r.ok) return ok(res, await r.json());
    } catch (err) { logger.warn({ err: (err as Error).message }, 'recommendations degraded to SQL fallback'); }
    inc('ms_recommendation_fallback_total');
  }
  const r = await query(`SELECT p.id, p.title, p.rating_avg, c.slug AS category, (SELECT min(price_minor) FROM product_variants WHERE product_id = p.id AND is_active) AS price_minor,
      (SELECT url FROM product_images WHERE product_id = p.id ORDER BY position LIMIT 1) AS image_url,
      (SELECT count(*) FROM product_events e WHERE e.product_id = p.id AND e.event_type = 'PURCHASE' AND e.created_at > now() - interval '30 days')::int AS recent_purchases
    FROM products p JOIN categories c ON c.id = p.category_id JOIN sellers s ON s.id = p.seller_id
    WHERE p.status = 'ACTIVE' AND p.deleted_at IS NULL AND s.status = 'APPROVED' AND ($1::uuid IS NULL OR p.id <> $1) AND ($2::text IS NULL OR c.slug = $2)
    ORDER BY recent_purchases DESC, p.rating_avg DESC, p.created_at DESC LIMIT $3`, [productId ?? null, category ?? null, limit]);
  ok(res, { strategy: 'popularity_fallback', fallback: true, items: r.rows.map((p) => ({ ...p, explanation: 'Popular with shoppers recently (AI recommendations unavailable)' })) });
}));
