import type { RequestHandler, Request } from 'express';
import { redis, redisReady } from '../lib/redis.js';
import { AppError } from '../lib/errors.js';
import { inc } from '../lib/metrics.js';

const local = new Map<string, { n: number; reset: number }>();

/**
 * Fixed-window limiter. Redis-backed so limits hold across API replicas; falls back to a
 * per-process window if Redis is down (degraded, never fully open).
 */
export function rateLimit(opts: { name: string; windowSec: number; max: number; key?: (req: Request) => string }): RequestHandler {
  return async (req, res, next) => {
    if (process.env.RATE_LIMIT_DISABLED === 'true') return next();
    const id = opts.key ? opts.key(req) : (req.user?.id ?? req.ip ?? 'anon');
    const bucket = Math.floor(Date.now() / 1000 / opts.windowSec);
    const k = `rl:${opts.name}:${id}:${bucket}`;
    let n: number;
    try {
      if (!redisReady()) throw new Error('no redis');
      n = await redis.incr(k);
      if (n === 1) await redis.expire(k, opts.windowSec + 1);
    } catch {
      const cur = local.get(k) ?? { n: 0, reset: Date.now() + opts.windowSec * 1000 };
      cur.n++; local.set(k, cur); n = cur.n;
      if (local.size > 10_000) for (const [kk, v] of local) if (v.reset < Date.now()) local.delete(kk);
    }
    res.setHeader('RateLimit-Limit', opts.max);
    res.setHeader('RateLimit-Remaining', Math.max(0, opts.max - n));
    if (n > opts.max) {
      inc('ms_rate_limited_total', { limiter: opts.name });
      res.setHeader('Retry-After', opts.windowSec);
      return next(new AppError(429, 'RATE_LIMITED', 'Too many requests, please slow down'));
    }
    next();
  };
}
