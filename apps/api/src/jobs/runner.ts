import { randomUUID } from 'node:crypto';
import { Queue, Worker, type Job, type ConnectionOptions } from 'bullmq';
import pino from 'pino';
import { pool, expireReservations, abandonCarts, reconcile, issueRefund, emailProvider } from '../services/index.js';

export const logger = pino({ level: process.env.NODE_ENV === 'test' ? 'silent' : (process.env.LOG_LEVEL ?? 'info'), base: { service: 'worker' }, timestamp: pino.stdTimeFunctions.isoTime });

/** topic -> queue routing. Every queue gets bounded retries with exponential backoff. */
export const ROUTES: Record<string, string> = {
  'notification.send': 'notifications', 'payment.auto_refund': 'payments', 'product.changed': 'catalog',
  'order.created': 'orders', 'order.paid': 'orders'
};
export const QUEUES = ['notifications', 'payments', 'catalog', 'orders', 'maintenance'] as const;
export const JOB_OPTS = { attempts: 5, backoff: { type: 'exponential' as const, delay: 2000 }, removeOnComplete: 1000, removeOnFail: 5000 };
const NOTIFICATION_CLAIM_TTL_MS = 120_000;

type Handler = (job: Job) => Promise<unknown>;

export const handlers: Record<string, Handler> = {
  /** Idempotent + concurrency-safe: atomically claims the notification in a short DB transaction before calling the provider. */
  'notification.send': async (job) => {
    const client = await pool.connect();
    let claimed: { id: string; email: string; subject: string; body: string; dedupe_key: string; claimToken: string } | null = null;
    try {
      await client.query('BEGIN');
      const r = await client.query(
        `SELECT n.id, n.status, n.subject, n.body, n.dedupe_key, n.claimed_at, u.email
           FROM notifications n
           JOIN users u ON u.id = n.user_id
          WHERE n.id = $1
          FOR UPDATE OF n SKIP LOCKED`,
        [job.data.notificationId]
      );
      const n = r.rows[0];
      if (!n || n.status === 'SENT') {
        await client.query('COMMIT');
        return { skipped: true };
      }
      const isFreshClaim = n.status === 'SENDING' && n.claimed_at && new Date(n.claimed_at).getTime() > Date.now() - NOTIFICATION_CLAIM_TTL_MS;
      if (isFreshClaim) {
        await client.query('COMMIT');
        return { skipped: true, reason: 'already_claimed' };
      }
      const claimToken = randomUUID();
      await client.query(
        `UPDATE notifications
            SET status = 'SENDING',
                attempts = attempts + 1,
                claimed_at = now(),
                claim_token = $2
          WHERE id = $1
            AND status <> 'SENT'`,
        [n.id, claimToken]
      );
      await client.query('COMMIT');
      claimed = { id: n.id, email: n.email, subject: n.subject, body: n.body, dedupe_key: n.dedupe_key, claimToken };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    try {
      const sent = await emailProvider.send({
        to: claimed.email,
        subject: claimed.subject,
        body: claimed.body,
        idempotencyKey: claimed.dedupe_key
      });
      await pool.query(
        `UPDATE notifications
            SET status = 'SENT',
                sent_at = now(),
                claimed_at = NULL,
                claim_token = NULL
          WHERE id = $1
            AND claim_token = $2
            AND status = 'SENDING'`,
        [claimed.id, claimed.claimToken]
      );
      return sent;
    } catch (err) {
      const maxAttempts = job.opts.attempts ?? 1;
      const nextStatus = job.attemptsMade + 1 >= maxAttempts ? 'FAILED' : 'PENDING';
      await pool.query(
        `UPDATE notifications
            SET status = $3,
                claimed_at = NULL,
                claim_token = NULL
          WHERE id = $1
            AND claim_token = $2
            AND status = 'SENDING'`,
        [claimed.id, claimed.claimToken, nextStatus]
      ).catch((releaseErr) => {
        logger.error(
          { notificationId: claimed.id, err: releaseErr instanceof Error ? releaseErr.message : String(releaseErr) },
          'failed to release notification claim after send error'
        );
      });
      throw err;
    }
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
  },
  'maintenance.recover-notifications': async () => {
    const r = await recoverStaleNotificationClaims();
    if (r.requeued || r.failed) logger.warn(r, 'recovered stale notification claims');
    return r;
  }
};

/**
 * Recovers notifications stuck in SENDING past NOTIFICATION_CLAIM_TTL_MS (e.g. worker crashed mid-send).
 * Uses FOR UPDATE SKIP LOCKED inside a short transaction so multiple workers can run recovery safely.
 * Re-queues recoverable claims via outbox_events using a claim-token-scoped dedupe_key so BullMQ
 * accepts the redispatch while preserving the notification's provider idempotencyKey.
 * Claims that have exhausted JOB_OPTS.attempts are marked FAILED and dead-lettered into failed_jobs.
 */
export async function recoverStaleNotificationClaims(limit = 50) {
  const client = await pool.connect();
  let requeued = 0;
  let failed = 0;
  try {
    await client.query('BEGIN');
    const rows = (
      await client.query<{ id: string; claim_token: string | null; attempts: number }>(
        `SELECT id, claim_token, attempts
           FROM notifications
          WHERE status = 'SENDING'
            AND (claimed_at IS NULL OR claimed_at <= now() - ($1 * interval '1 millisecond'))
          ORDER BY claimed_at ASC NULLS FIRST
          LIMIT $2
          FOR UPDATE SKIP LOCKED`,
        [NOTIFICATION_CLAIM_TTL_MS, limit]
      )
    ).rows;

    for (const row of rows) {
      const claimKey = row.claim_token ?? `attempt_${row.attempts}`;
      const exhausted = row.attempts >= JOB_OPTS.attempts;
      const updated = await client.query(
        `UPDATE notifications
            SET status = $3,
                claimed_at = NULL,
                claim_token = NULL
          WHERE id = $1
            AND status = 'SENDING'
            AND (claim_token IS NOT DISTINCT FROM $2)
            AND (claimed_at IS NULL OR claimed_at <= now() - ($4 * interval '1 millisecond'))`,
        [row.id, row.claim_token, exhausted ? 'FAILED' : 'PENDING', NOTIFICATION_CLAIM_TTL_MS]
      );
      if (updated.rowCount !== 1) continue;

      if (exhausted) {
        await client.query(
          `INSERT INTO failed_jobs(queue, job_id, name, payload, error, attempts)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (queue, job_id) DO UPDATE
             SET error = EXCLUDED.error,
                 attempts = EXCLUDED.attempts,
                 failed_at = now(),
                 resolved_at = NULL`,
          [
            ROUTES['notification.send'],
            `notify_${row.id}`,
            'notification.send',
            JSON.stringify({ notificationId: row.id }),
            'notification claim expired after maximum delivery attempts',
            row.attempts
          ]
        );
        failed++;
      } else {
        await client.query(
          `INSERT INTO outbox_events(topic, payload, dedupe_key)
           VALUES ('notification.send', $1, $2)
           ON CONFLICT (dedupe_key) DO NOTHING`,
          [JSON.stringify({ notificationId: row.id }), `notify:recover:${row.id}:${claimKey}`]
        );
        requeued++;
      }
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
  return { requeued, failed };
}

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
    w.on('failed', (job, err) => {
      void recordFailure(job, err).catch((recordErr) => {
        logger.error(
          {
            queue: job?.queueName ?? name,
            jobId: job?.id,
            name: job?.name,
            err: recordErr instanceof Error ? recordErr.message : String(recordErr),
            originalErr: err.message
          },
          'failed to record job failure'
        );
      });
    });
    return w;
  });
}

/**
 * BullMQ connection from REDIS_URL. `rediss://` enables TLS (certificate verification on), and the username/password
 * are percent-decoded because URL() keeps them encoded (e.g. Aiven Valkey credentials).
 */
export function redisConnection(raw = process.env.REDIS_URL ?? 'redis://localhost:6379') {
  const url = new URL(raw);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: url.username ? decodeURIComponent(url.username) : undefined, // URL() keeps credentials percent-encoded
    password: url.password ? decodeURIComponent(url.password) : undefined,
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
    maxRetriesPerRequest: null
  };
}

export interface JobRunnerOptions { mode: 'worker' | 'embedded'; redisUrl?: string; concurrency?: number; pollMinMs?: number; pollMaxMs?: number }
export interface JobRunner {
  queues: Map<string, Queue>;
  /** Resolves once the repeatable schedules are registered (requires Redis). */
  ready: Promise<void>;
  state(): { lastRelayAt: number; relayErrors: number; pollDelayMs: number; pollMaxMs: number };
  /** Stops polling, waits for in-flight relay and active jobs, closes queues. Does NOT close the DB pool. */
  stop(): Promise<void>;
}

/**
 * Runs the queues, processors, schedules and outbox relay — used by the dedicated worker and by the API
 * (JOBS_MODE=embedded). Safe with several instances (e.g. deploy overlap): schedules are upserted by id,
 * each BullMQ job is processed once, the relay and expiry claim rows with FOR UPDATE SKIP LOCKED and are idempotent.
 */
export function startJobRunner(opts: JobRunnerOptions): JobRunner {
  const connection = redisConnection(opts.redisUrl);
  const concurrency = opts.concurrency ?? Number(process.env.WORKER_CONCURRENCY ?? 2);
  const minMs = opts.pollMinMs ?? Number(process.env.OUTBOX_POLL_MS ?? 1000);
  const maxMs = Math.max(minMs, opts.pollMaxMs ?? Number(process.env.OUTBOX_IDLE_MAX_MS ?? 30_000));
  const queues = new Map(QUEUES.map((q) => [q, new Queue(q, { connection })]));
  const workers = startWorkers(connection, concurrency);
  // Unhandled 'error' events would crash the process (fatal for the API in embedded mode): log them instead,
  // at most once a minute per source while Redis is unreachable (reconnect attempts would otherwise flood the logs).
  const lastWarn = new Map<string, { at: number; suppressed: number }>();
  const warnThrottled = (source: string, err: Error) => {
    const e = lastWarn.get(source);
    if (e && Date.now() - e.at < 60_000) { e.suppressed++; return; }
    logger.warn({ source, err: err.message, suppressed: e?.suppressed ?? 0 }, 'redis connection error (job runner)');
    lastWarn.set(source, { at: Date.now(), suppressed: 0 });
  };
  for (const q of queues.values()) q.on('error', (err) => warnThrottled(`queue:${q.name}`, err));
  for (const w of workers) w.on('error', (err) => warnThrottled(`worker:${w.name}`, err));

  let stopped = false, delay = minMs, lastRelayAt = Date.now(), relayErrors = 0;

  // Repeatable maintenance jobs (BullMQ dedupes repeatables by key, so N replicas schedule once).
  const maint = queues.get('maintenance')!;
  const ready = (async () => {
    if (stopped) return;
    await maint.upsertJobScheduler('expire-reservations', { every: 60_000 }, { name: 'maintenance.expire-reservations' });
    if (stopped) return;
    await maint.upsertJobScheduler('abandon-carts', { every: 3_600_000 }, { name: 'maintenance.abandon-carts' });
    if (stopped) return;
    await maint.upsertJobScheduler('reconcile', { every: 900_000 }, { name: 'maintenance.reconcile' });
    if (stopped) return;
    await maint.upsertJobScheduler('recover-notifications', { every: 60_000 }, { name: 'maintenance.recover-notifications' });
    if (stopped) return;
    logger.info({ mode: opts.mode, concurrency, pollMinMs: minMs, pollMaxMs: maxMs }, 'job runner started');
  })();
  const readySettled = ready.catch((err) => {
    logger.error({ mode: opts.mode, err: err instanceof Error ? err.message : String(err) }, 'job schedules not registered');
  });

  // One expiry pass at start-up (a free instance may have been asleep past reservation TTLs). Transactional + idempotent.
  const startupExpiry = expireReservations()
    .then((n) => { if (n) logger.info({ expired: n }, 'start-up reservation expiry pass'); })
    .catch((err) => logger.error({ err: (err as Error).message }, 'start-up reservation expiry pass failed'));

  // Recover any stale notification claims left behind by a previously crashed worker.
  const startupNotificationRecovery = recoverStaleNotificationClaims()
    .then((r) => { if (r.requeued || r.failed) logger.warn(r, 'start-up stale notification claim recovery'); })
    .catch((err) => logger.error({ err: err instanceof Error ? err.message : String(err) }, 'start-up stale notification claim recovery failed'));

  // Adaptive outbox relay: minMs after a non-empty batch, doubling up to maxMs while idle or when the broker is down.
  // Rows are only claimed when Redis is ready, so an unreachable broker never holds a DB transaction open.
  let timer: NodeJS.Timeout | undefined, inFlight: Promise<void> | null = null;
  const brokerReady = async () => {
    const client = await Promise.race([maint.client, new Promise<null>((r) => setTimeout(() => r(null), 1000))]).catch(() => null);
    return client?.status === 'ready';
  };
  const tick = async () => {
    inFlight = (async () => {
      try {
        if (!(await brokerReady())) { delay = Math.min(delay * 2, maxMs); return; }
        const n = await relayOutbox(queues);
        lastRelayAt = Date.now(); relayErrors = 0;
        delay = n > 0 ? minMs : Math.min(delay * 2, maxMs);
        if (n) logger.debug({ n }, 'outbox relayed');
      } catch (err) {
        relayErrors++; delay = Math.min(delay * 2, maxMs);
        logger.error({ err: (err as Error).message, relayErrors }, 'outbox relay failed');
      }
    })();
    await inFlight; inFlight = null;
    if (!stopped) timer = setTimeout(() => void tick(), delay);
  };
  timer = setTimeout(() => void tick(), minMs);

  let stopping: Promise<void> | null = null;
  return {
    queues, ready,
    state: () => ({ lastRelayAt, relayErrors, pollDelayMs: delay, pollMaxMs: maxMs }),
    stop: () => (stopping ??= (async () => {
      stopped = true; clearTimeout(timer);
      await inFlight; // let a claimed outbox batch commit
      await startupExpiry; // let the start-up expiry transaction finish
      await startupNotificationRecovery; // let start-up stale notification recovery finish
      await readySettled; // wait for in-flight schedule registration before closing queues
      await Promise.allSettled(workers.map((w) => w.close())); // waits for in-flight jobs
      await Promise.allSettled([...queues.values()].map((q) => q.close()));
      logger.info({ mode: opts.mode }, 'job runner stopped');
    })())
  };
}
