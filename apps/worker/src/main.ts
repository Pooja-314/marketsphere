import { Queue } from 'bullmq';
import http from 'node:http';
import { pool } from '@marketsphere/api/services';
import { logger, QUEUES, startWorkers, relayOutbox } from './jobs.js';

const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
const connection = {
  host: url.hostname,
  port: Number(url.port || 6379),
  username: url.username ? decodeURIComponent(url.username) : undefined, // URL() keeps credentials percent-encoded
  password: url.password ? decodeURIComponent(url.password) : undefined,
  ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
  maxRetriesPerRequest: null
};
const queues = new Map(QUEUES.map((q) => [q, new Queue(q, { connection })]));
const workers = startWorkers(connection, Number(process.env.WORKER_CONCURRENCY ?? 5));

// Repeatable maintenance jobs (BullMQ dedupes repeatables by key, so N replicas schedule once).
const maint = queues.get('maintenance')!;
await maint.upsertJobScheduler('expire-reservations', { every: 60_000 }, { name: 'maintenance.expire-reservations' });
await maint.upsertJobScheduler('abandon-carts', { every: 3_600_000 }, { name: 'maintenance.abandon-carts' });
await maint.upsertJobScheduler('reconcile', { every: 900_000 }, { name: 'maintenance.reconcile' });

let lastRelay = Date.now(), relayErrors = 0;
const relay = setInterval(async () => {
  try { const n = await relayOutbox(queues); lastRelay = Date.now(); relayErrors = 0; if (n) logger.debug({ n }, 'outbox relayed'); }
  catch (err) { relayErrors++; logger.error({ err: (err as Error).message, relayErrors }, 'outbox relay failed'); }
}, Number(process.env.OUTBOX_POLL_MS ?? 1000));

const health = http.createServer(async (_req, res) => {
  const counts = Object.fromEntries(await Promise.all([...queues].map(async ([n, q]) => [n, await q.getJobCounts('waiting', 'active', 'failed', 'delayed').catch(() => null)])));
  const healthy = Date.now() - lastRelay < 30_000;
  res.writeHead(healthy ? 200 : 503, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ status: healthy ? 'ok' : 'degraded', lastRelayAgoMs: Date.now() - lastRelay, relayErrors, queues: counts }));
}).listen(Number(process.env.WORKER_HEALTH_PORT ?? 4100));
logger.info('worker started');

async function shutdown(signal: string) {
  logger.info({ signal }, 'worker shutting down: finishing active jobs');
  clearInterval(relay);
  health.close();
  await Promise.allSettled(workers.map((w) => w.close())); // waits for in-flight jobs
  await Promise.allSettled([...queues.values()].map((q) => q.close()));
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
