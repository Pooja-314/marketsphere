import { Queue, Worker, type Job, type ConnectionOptions } from 'bullmq';
import pino from 'pino';
import { pool, expireReservations, abandonCarts, reconcile, issueRefund, emailProvider } from '@marketsphere/api/services';

export const logger = pino({ level: process.env.NODE_ENV === 'test' ? 'silent' : (process.env.LOG_LEVEL ?? 'info'), base: { service: 'worker' }, timestamp: pino.stdTimeFunctions.isoTime });

/** topic -> queue routing. Every queue gets bounded retries with exponential backoff. */
export const ROUTES: Record<string, string> = {
  'notification.send': 'notifications', 'payment.auto_refund': 'payments', 'product.changed': 'catalog',
  'order.created': 'orders', 'order.paid': 'orders'
};
export const QUEUES = ['notifications', 'payments', 'catalog', 'orders', 'maintenance'] as const;
export const JOB_OPTS = { attempts: 5, backoff: { type: 'exponential' as const, delay: 2000 }, removeOnComplete: 1000, removeOnFail: 5000 };

type Handler = (job: Job) => Promise<unknown>;

export const handlers: Record<string, Handler> = {
  /** Idempotent: a notification already SENT is skipped, so retries/duplicates never double-send. */
  'notification.send': async (job) => {
    const r = await pool.query(`SELECT n.*, u.email FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.id = $1 FOR UPDATE SKIP LOCKED`, [job.data.notificationId]);
    const n = r.rows[0];
    if (!n || n.status === 'SENT') return { skipped: true };
    await pool.query(`UPDATE notifications SET attempts = attempts + 1 WHERE id = $1`, [n.id]);
    const sent = await emailProvider.send({ to: n.email, subject: n.subject, body: n.body, idempotencyKey: n.dedupe_key });
    await pool.query(`UPDATE notifications SET status = 'SENT', sent_at = now() WHERE id = $1 AND status <> 'SENT'`, [n.id]);
    return sent;
  },
  /** Idempotent by key: re-running can never create a second refund. */
  'payment.auto_refund': async (job) => issueRefund({ orderId: job.data.orderId, amountMinor: null, reason: 'Payment received after order closed', actorId: null, idempotencyKey: `auto_refund:${job.data.paymentId}` }),
  'product.changed': async (job) => {
    const url = process.env.AI_SERVICE_URL ?? 'http://localhost:8000';
    const r = await fetch(`${url}/v1/index/products/${job.data.productId}`, { method: 'POST', headers: { Authorization: `Bearer ${process.env.AI_SERVICE_TOKEN}` }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`reindex failed: ${r.status}`); // retried with backoff; DLQ after 5 attempts
    return r.json();
  },
  'order.created': async (job) => ({ logged: job.data.orderId }),
  'order.paid': async (job) => {
    await pool.query(`INSERT INTO notifications(user_id, channel, template, subject, body, dedupe_key, status)
      SELECT u.id, 'IN_APP', 'fulfilment_ready', 'New order ready to pick', 'Order ' || o.order_number || ' is paid and ready for fulfilment.', 'pick:' || o.id || ':' || u.id, 'SENT'
      FROM orders o CROSS JOIN users u WHERE o.id = $1 AND u.role = 'WAREHOUSE' AND u.status = 'ACTIVE' ON CONFLICT (dedupe_key) DO NOTHING`, [job.data.orderId]);
    return { notifiedWarehouse: true };
  },
  'maintenance.expire-reservations': async () => ({ expired: await expireReservations() }),
  'maintenance.abandon-carts': async () => ({ abandoned: await abandonCarts(Number(process.env.CART_ABANDON_HOURS ?? 72)) }),
  'maintenance.reconcile': async () => {
    const r = await reconcile();
    if (!r.healthy) logger.warn({ issues: r.issues }, 'reconciliation found integrity issues');
    return { healthy: r.healthy };
  }
};

/**
 * Transactional-outbox relay: claim PENDING events with SKIP LOCKED (safe with many workers), enqueue with
 * jobId = dedupe_key (BullMQ ignores duplicates), then mark DISPATCHED. If Redis is down the rows stay PENDING.
 */
export async function relayOutbox(queues: Map<string, Queue>, batch = 50) {
  const client = await pool.connect();
  let dispatched = 0;
  try {
    await client.query('BEGIN');
    const rows = (await client.query(`SELECT * FROM outbox_events WHERE status = 'PENDING' ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`, [batch])).rows;
    for (const ev of rows) {
      const q = queues.get(ROUTES[ev.topic] ?? '');
      if (!q) { await client.query(`UPDATE outbox_events SET status = 'FAILED', last_error = 'no route for topic' WHERE id = $1`, [ev.id]); continue; }
      try {
        await q.add(ev.topic, ev.payload, { ...JOB_OPTS, jobId: ev.dedupe_key.replace(/:/g, '_') });
        await client.query(`UPDATE outbox_events SET status = 'DISPATCHED', dispatched_at = now(), attempts = attempts + 1 WHERE id = $1`, [ev.id]);
        dispatched++;
      } catch (err) {
        await client.query(`UPDATE outbox_events SET attempts = attempts + 1, last_error = $2 WHERE id = $1`, [ev.id, (err as Error).message.slice(0, 300)]);
        break; // broker unavailable: stop this batch, retry next tick
      }
    }
    await client.query('COMMIT');
  } catch (err) { await client.query('ROLLBACK'); throw err; } finally { client.release(); }
  return dispatched;
}

/** Dead-letter: after the final attempt the job is recorded in failed_jobs for controlled replay (admin UI). */
export async function recordFailure(job: Job | undefined, err: Error) {
  if (!job) return;
  const final = job.attemptsMade >= (job.opts.attempts ?? 1);
  logger[final ? 'error' : 'warn']({ queue: job.queueName, jobId: job.id, name: job.name, attempt: job.attemptsMade, err: err.message }, final ? 'job dead-lettered' : 'job failed; will retry');
  if (final) await pool.query(`INSERT INTO failed_jobs(queue, job_id, name, payload, error, attempts) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (queue, job_id) DO UPDATE SET error = EXCLUDED.error, attempts = EXCLUDED.attempts, failed_at = now(), resolved_at = NULL`,
    [job.queueName, String(job.id), job.name, job.data, err.message.slice(0, 1000), job.attemptsMade]);
}

export function startWorkers(connection: ConnectionOptions, concurrency = 5) {
  return QUEUES.map((name) => {
    const w = new Worker(name, async (job) => {
      const h = handlers[job.name];
      if (!h) throw new Error(`no handler for ${job.name}`);
      const t = Date.now();
      const res = await h(job);
      logger.info({ queue: name, job: job.name, jobId: job.id, ms: Date.now() - t }, 'job completed');
      return res;
    }, { connection, concurrency });
    w.on('failed', (job, err) => { void recordFailure(job, err); });
    return w;
  });
}
