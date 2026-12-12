import { Redis } from 'ioredis';
import { config } from '../config.js';
import { logger } from './logger.js';

export const redis = new Redis(config.REDIS_URL, {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  retryStrategy: (times) => Math.min(times * 500, 5000)
});
redis.on('error', (err) => logger.warn({ err: err.message }, 'redis error'));

export async function connectRedis() {
  try { await redis.connect(); } catch (err: any) { logger.warn({ err: err.message }, 'redis unavailable at boot; degraded mode'); }
}
export const redisReady = () => redis.status === 'ready';
