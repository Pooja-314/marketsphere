import type { Server } from 'node:http';
import { createApp } from './app.js';
import { config } from './config.js';
import { logger } from './lib/logger.js';
import { pool } from './lib/db.js';
import { connectRedis, redis } from './lib/redis.js';
import { markShuttingDown } from './modules/health.js';
import type { JobRunner } from './jobs/runner.js';

let stopping = false;
let server: Server | undefined = undefined; // assigned once listening starts; read by shutdown()
let jobs: JobRunner | null = null;
let jobsLoading: Promise<void> | null = null;

// Graceful shutdown: fail readiness, stop accepting, drain in-flight requests and background jobs, then close pools.
// Registered before listening, so a SIGTERM at any point during start-up is handled.
async function shutdown(signal: string, exitCode = 0) {
  if (stopping) return; stopping = true;
  logger.info({ signal }, 'shutting down');
  markShuttingDown();
  const forceExitTimer = setTimeout(() => { logger.error({ signal }, 'forced exit after 20s'); process.exit(1); }, 20_000);
  forceExitTimer.unref();

  let finishPromise: Promise<void> | null = null;
  const finish = () => (finishPromise ??= (async () => {
    await jobsLoading; // ensure any pending dynamic import resolves before stopping jobs
    await jobs?.stop().catch((err) => logger.error({ err: (err as Error).message }, 'job runner stop failed')); // background jobs finish before the DB pool closes
    await pool.end().catch(() => undefined);
    redis.disconnect();
    clearTimeout(forceExitTimer);
    logger.info({ signal }, 'shutdown complete');
    process.exit(exitCode);
  })());

  const s = server;
  if (!s) return finish(); // still awaiting connectRedis() or binding failed: start-up checks `stopping`
  if (s.listening) return void s.close(() => void finish());
  // listen() called but not bound yet: never close() a non-listening server; close once bound, or finish if binding fails
  const onListening = () => { s.off('error', onError); s.close(() => void finish()); };
  const onError = () => { s.off('listening', onListening); void finish(); };
  s.once('listening', onListening);
  s.once('error', onError);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandled rejection'));

await connectRedis();
if (stopping) {
  logger.info('shutdown requested during start-up; HTTP server not started');
} else {
  const s = createApp().listen(config.API_PORT, () => {
    if (stopping) return;
    logger.info({ port: config.API_PORT }, 'MarketSphere API listening');
    // Background jobs in-process when JOBS_MODE=embedded, started only once the port is bound (loaded lazily: with
    // 'off' the API never imports BullMQ). A failure here never stops the API from serving requests.
    if (config.JOBS_MODE !== 'embedded' || stopping) return;
    jobsLoading = import('./jobs/runner.js')
      .then(({ startJobRunner }) => {
        if (stopping) return;
        const runner = startJobRunner({ mode: 'embedded' });
        jobs = runner;
        if (stopping) void runner.stop().catch((err) => logger.error({ err: (err as Error).message }, 'job runner stop failed'));
      })
      .catch((err) => logger.error({ err: (err as Error).message }, 'embedded job runner failed to start; continuing without background jobs'));
  });
  server = s;
  s.on('error', (err: NodeJS.ErrnoException) => {
    if (!s.listening && server === s) server = undefined;
    logger.error({ port: config.API_PORT, code: err.code, err: err.message }, 'MarketSphere API server error');
    void shutdown('SERVER_ERROR', 1);
  });
  s.keepAliveTimeout = 65_000;
}
