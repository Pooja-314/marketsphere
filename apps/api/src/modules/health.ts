import { Router } from 'express';
import { pool } from '../lib/db.js';
import { redis, redisReady } from '../lib/redis.js';
import { render } from '../lib/metrics.js';
import { config } from '../config.js';

export const healthRouter = Router();
let shuttingDown = false;
export const markShuttingDown = () => { shuttingDown = true; };

/** Liveness: the process is up. Never checks dependencies (avoids restart storms). */
healthRouter.get('/health/live', (_req, res) => res.json({ status: 'ok', uptimeSec: Math.round(process.uptime()) }));

/** Readiness: DB is required; Redis and AI are reported but degrade gracefully. */
healthRouter.get('/health/ready', async (_req, res) => {
  const checks: Record<string, { ok: boolean; latencyMs?: number; detail?: string }> = {};
  const t0 = Date.now();
  try { await pool.query('SELECT 1'); checks.database = { ok: true, latencyMs: Date.now() - t0 }; }
  catch (e) { checks.database = { ok: false, detail: (e as Error).message.slice(0, 120) }; }
  const t1 = Date.now();
  try { if (!redisReady()) throw new Error(redis.status); await redis.ping(); checks.redis = { ok: true, latencyMs: Date.now() - t1 }; }
  catch (e) { checks.redis = { ok: false, detail: `degraded: ${(e as Error).message}` }; }
  try {
    const r = await fetch(`${config.AI_SERVICE_URL}/health/live`, { signal: AbortSignal.timeout(1000) });
    checks.aiService = { ok: r.ok };
  } catch { checks.aiService = { ok: false, detail: 'degraded: AI features fall back' }; }
  const ready = checks.database.ok && !shuttingDown;
  res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready', shuttingDown, checks, pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount } });
});

healthRouter.get('/metrics', (_req, res) => {
  res.type('text/plain; version=0.0.4').send(render() + `ms_db_pool_total ${pool.totalCount}\nms_db_pool_waiting ${pool.waitingCount}\n`);
});
