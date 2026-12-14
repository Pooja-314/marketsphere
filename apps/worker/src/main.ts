import http from 'node:http';
import { pool } from '@marketsphere/api/services';
import { logger, QUEUES, startJobRunner } from './jobs.js';

const SHUTDOWN_TIMEOUT_MS = 20_000;
const HEALTH_CHECK_TIMEOUT_MS = 1_500;

// Dedicated worker (paid hosting). On a single free API instance use JOBS_MODE=embedded instead; running both is
// safe (schedules/jobs/outbox rows are deduplicated) but redundant. Redis TLS + credential decoding: redisConnection().
const runner = startJobRunner({ mode: 'worker', concurrency: Number(process.env.WORKER_CONCURRENCY ?? 2) });

let shuttingDown = false;
let shutdownPromise: Promise<void> | null = null;
let health: http.Server | undefined;

function closeHealthServer(server: http.Server | undefined): Promise<void> {
  if (!server) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const close = () => server.close((err) => (err ? reject(err) : resolve()));
    if (server.listening) return void close();
    const onListening = () => { server.off('error', onError); close(); };
    const onError = () => { server.off('listening', onListening); resolve(); };
    server.once('listening', onListening);
    server.once('error', onError);
  });
}

function shutdown(signal: string, exitCode = 0): Promise<void> {
  if (shutdownPromise) return shutdownPromise;
  shuttingDown = true;
  logger.info({ signal }, 'worker shutting down: finishing active jobs');

  const forceExitTimer = setTimeout(() => {
    logger.error({ signal, timeoutMs: SHUTDOWN_TIMEOUT_MS }, 'worker forced exit after shutdown timeout');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  shutdownPromise = (async () => {
    let failed = exitCode !== 0;

    try {
      await closeHealthServer(health);
    } catch (err) {
      failed = true;
      logger.error({ signal, err: err instanceof Error ? err.message : String(err) }, 'worker health server close failed');
    }

    try {
      await runner.stop(); // relay stopped, in-flight jobs finished, queues closed
    } catch (err) {
      failed = true;
      logger.error({ signal, err: err instanceof Error ? err.message : String(err) }, 'worker job runner stop failed');
    }

    try {
      await pool.end();
    } catch (err) {
      failed = true;
      logger.error({ signal, err: err instanceof Error ? err.message : String(err) }, 'worker database pool close failed');
    }

    clearTimeout(forceExitTimer);
    if (failed) {
      logger.error({ signal }, 'worker shutdown completed with errors');
      process.exit(1);
    }
    logger.info({ signal }, 'worker shutdown complete');
    process.exit(0);
  })();

  return shutdownPromise;
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

try {
  await runner.ready;
} catch (err) {
  if (!shuttingDown) {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, 'worker failed to initialize');
    await shutdown('STARTUP_ERROR', 1);
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function hasPing(client: unknown): client is { ping: () => Promise<string> } {
  return typeof client === 'object' && client !== null && 'ping' in client && typeof (client as { ping?: unknown }).ping === 'function';
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

if (shuttingDown) {
  logger.info('worker shutdown requested during start-up; health server not started');
  await shutdownPromise;
} else {
  const healthPort = Number(process.env.WORKER_HEALTH_PORT ?? 4100);
  const server = http.createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendJson(res, 405, { status: 'method_not_allowed' });
      }
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;

      if (pathname === '/health/live' || pathname === '/livez') {
        return sendJson(res, 200, {
          status: 'alive',
          uptimeSec: Math.round(process.uptime()),
          shuttingDown
        });
      }

      if (pathname !== '/' && pathname !== '/health/ready' && pathname !== '/readyz') {
        return sendJson(res, 404, { status: 'not_found' });
      }

      type QueueHealth =
        | { ok: true; latencyMs: number; counts: Record<string, number> }
        | { ok: false; detail: string };

      const checks: {
        redis: { ok: boolean; status?: string; latencyMs?: number; detail?: string };
        database: { ok: boolean; latencyMs?: number; detail?: string };
        relay: { ok: boolean; lastRelayAgoMs: number; relayErrors: number; pollDelayMs: number; pollMaxMs: number };
        queues: { ok: boolean; required: number; healthy: number; failed?: string[] };
      } = {
        redis: { ok: false },
        database: { ok: false },
        relay: { ok: false, lastRelayAgoMs: 0, relayErrors: 0, pollDelayMs: 0, pollMaxMs: 0 },
        queues: { ok: false, required: QUEUES.length, healthy: 0 }
      };

      const tRedis = Date.now();
      try {
        const maint = runner.queues.get('maintenance');
        if (!maint) throw new Error('maintenance queue unavailable');
        const client = await withTimeout(maint.client, HEALTH_CHECK_TIMEOUT_MS, 'redis client');
        if (client.status !== 'ready') throw new Error(`redis status: ${client.status}`);
        if (hasPing(client)) {
          await withTimeout(client.ping(), HEALTH_CHECK_TIMEOUT_MS, 'redis ping');
        } else {
          await withTimeout(maint.getJobCounts('waiting'), HEALTH_CHECK_TIMEOUT_MS, 'redis probe');
        }
        checks.redis = { ok: true, status: client.status, latencyMs: Date.now() - tRedis };
      } catch (err) {
        checks.redis = { ok: false, detail: err instanceof Error ? err.message.slice(0, 160) : String(err) };
      }

      const tDb = Date.now();
      try {
        await withTimeout(pool.query('SELECT 1'), HEALTH_CHECK_TIMEOUT_MS, 'database ping');
        checks.database = { ok: true, latencyMs: Date.now() - tDb };
      } catch (err) {
        checks.database = { ok: false, detail: err instanceof Error ? err.message.slice(0, 160) : String(err) };
      }

      const s = runner.state();
      const lastRelayAgoMs = Date.now() - s.lastRelayAt;
      checks.relay = {
        ok: lastRelayAgoMs < s.pollMaxMs + 30_000, // relay backs off to pollMaxMs while idle
        lastRelayAgoMs,
        relayErrors: s.relayErrors,
        pollDelayMs: s.pollDelayMs,
        pollMaxMs: s.pollMaxMs
      };

      const queueEntries: Array<readonly [string, QueueHealth]> = await Promise.all(
        QUEUES.map(async (name): Promise<readonly [string, QueueHealth]> => {
          if (!checks.redis.ok) {
            return [name, { ok: false, detail: 'skipped: redis not ready' }];
          }
          const q = runner.queues.get(name);
          if (!q) {
            return [name, { ok: false, detail: 'queue not initialized' }];
          }
          const tQueue = Date.now();
          try {
            const counts = await withTimeout(
              q.getJobCounts('waiting', 'active', 'failed', 'delayed'),
              HEALTH_CHECK_TIMEOUT_MS,
              `queue:${name}`
            );
            return [name, { ok: true, latencyMs: Date.now() - tQueue, counts }];
          } catch (err) {
            return [name, { ok: false, detail: err instanceof Error ? err.message.slice(0, 160) : String(err) }];
          }
        })
      );

      const failedQueues = queueEntries.filter(([, q]) => !q.ok).map(([name]) => name);
      checks.queues = {
        ok: failedQueues.length === 0,
        required: QUEUES.length,
        healthy: QUEUES.length - failedQueues.length,
        ...(failedQueues.length > 0 ? { failed: failedQueues } : {})
      };

      const queues = Object.fromEntries(queueEntries);
      const ready = !shuttingDown && checks.redis.ok && checks.database.ok && checks.relay.ok && checks.queues.ok;
      return sendJson(res, ready ? 200 : 503, {
        status: ready ? 'ready' : 'not_ready',
        shuttingDown,
        uptimeSec: Math.round(process.uptime()),
        checks,
        pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
        queues
      });
    } catch (err) {
      logger.error({ err: err instanceof Error ? err.message : String(err) }, 'worker health check handler failed');
      if (!res.headersSent) {
        sendJson(res, 503, { status: 'not_ready', error: 'health check failed' });
      }
    }
  });
  health = server;
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (!server.listening && health === server) health = undefined;
    logger.error({ port: healthPort, code: err.code, err: err.message }, 'worker health server error');
    void shutdown('HEALTH_SERVER_ERROR', 1);
  });
  server.listen(healthPort, () => {
    if (!shuttingDown) logger.info({ port: healthPort }, 'worker started');
  });
}
