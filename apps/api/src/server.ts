import { createApp } from './app.js';
import { config } from './config.js';
import { logger } from './lib/logger.js';
import { pool } from './lib/db.js';
import { connectRedis, redis } from './lib/redis.js';
import { markShuttingDown } from './modules/health.js';

await connectRedis();
const server = createApp().listen(config.API_PORT, () => logger.info({ port: config.API_PORT }, 'MarketSphere API listening'));
server.keepAliveTimeout = 65_000;

// Graceful shutdown: fail readiness, stop accepting, drain in-flight requests, then close pools.
let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return; stopping = true;
  logger.info({ signal }, 'shutting down');
  markShuttingDown();
  setTimeout(() => { logger.error('forced exit after 20s'); process.exit(1); }, 20_000).unref();
  server.close(async () => {
    await pool.end().catch(() => undefined);
    redis.disconnect();
    logger.info('shutdown complete');
    process.exit(0);
  });
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandled rejection'));
