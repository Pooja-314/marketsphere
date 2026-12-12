import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Queue, QueueEvents, type Job } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { pool } from '@marketsphere/api/services';
import { handlers, relayOutbox, recordFailure, QUEUES } from '../src/jobs.js';

const url = new URL(process.env.REDIS_URL!);
const connection = { host: url.hostname, port: Number(url.port || 6379), maxRetriesPerRequest: null };
const prefix = `t${Date.now()}`;
let queues: Map<string, Queue>;
async function user() {
  return (await pool.query(`INSERT INTO users(email, password_hash, full_name, role) VALUES ($1,'x','Worker Test','CUSTOMER') RETURNING id`, [`w-${randomUUID()}@t.dev`])).rows[0].id as string;
}

beforeAll(() => { queues = new Map(QUEUES.map((q) => [q, new Queue(q, { connection, prefix })])); });
afterAll(async () => { for (const q of queues.values()) { await q.obliterate({ force: true }); await q.close(); } });

describe('worker', () => {
  it('notification handler sends once; retries/duplicates are no-ops', async () => {
    const uid = await user();
    const n = (await pool.query(`INSERT INTO notifications(user_id, channel, template, subject, body, dedupe_key) VALUES ($1,'EMAIL','t','s','b',$2) RETURNING id`, [uid, randomUUID()])).rows[0];
    const job = { data: { notificationId: n.id } } as Job;
    expect(await handlers['notification.send'](job)).toHaveProperty('messageId');
    expect(await handlers['notification.send'](job)).toEqual({ skipped: true });
    const row = (await pool.query(`SELECT status, attempts FROM notifications WHERE id = $1`, [n.id])).rows[0];
    expect(row).toEqual({ status: 'SENT', attempts: 1 });
  });

  it('outbox relay dispatches each event once even when two relays run concurrently', async () => {
    const keys = Array.from({ length: 5 }, () => `relay:${randomUUID()}`);
    for (const k of keys) await pool.query(`INSERT INTO outbox_events(topic, payload, dedupe_key) VALUES ('order.created', '{"orderId":"x"}', $1)`, [k]);
    const [a, b] = await Promise.all([relayOutbox(queues), relayOutbox(queues)]);
    expect(a + b).toBeGreaterThanOrEqual(5);
    const st = (await pool.query(`SELECT status FROM outbox_events WHERE dedupe_key = ANY($1)`, [keys])).rows;
    expect(st.every((r) => r.status === 'DISPATCHED')).toBe(true);
    const waiting = await queues.get('orders')!.getJobs(['waiting', 'delayed', 'active', 'completed']);
    for (const k of keys) expect(waiting.filter((j) => j.id === k.replace(/:/g, '_'))).toHaveLength(1);
  });

  it('unroutable topics are marked FAILED instead of blocking the outbox', async () => {
    const k = `bad:${randomUUID()}`;
    await pool.query(`INSERT INTO outbox_events(topic, payload, dedupe_key) VALUES ('no.such.topic', '{}', $1)`, [k]);
    await relayOutbox(queues);
    expect((await pool.query(`SELECT status FROM outbox_events WHERE dedupe_key = $1`, [k])).rows[0].status).toBe('FAILED');
  });

  it('a job that keeps failing is retried with backoff then dead-lettered into failed_jobs', async () => {
    const q = new Queue('catalog', { connection, prefix });
    const events = new QueueEvents('catalog', { connection, prefix });
    const { Worker } = await import('bullmq');
    const w = new Worker('catalog', async (job) => handlers[job.name](job), { connection, prefix });
    w.on('failed', (job, err) => void recordFailure(job, err));
    const job = await q.add('product.changed', { productId: randomUUID() }, { attempts: 3, backoff: { type: 'fixed', delay: 50 }, jobId: `dlq-${randomUUID()}` });
    await new Promise<void>((resolve) => events.on('failed', ({ jobId }) => { if (jobId === job.id) setTimeout(resolve, 300); }));
    await new Promise((r) => setTimeout(r, 1500));
    const row = (await pool.query(`SELECT * FROM failed_jobs WHERE job_id = $1`, [job.id])).rows[0];
    expect(row).toBeTruthy();
    expect(row.attempts).toBe(3);
    expect(row.error).toMatch(/fetch failed|reindex failed/);
    await w.close(); await events.close(); await q.close();
  });

  it('maintenance jobs run the shared domain services', async () => {
    expect(await handlers['maintenance.expire-reservations']({} as Job)).toHaveProperty('expired');
    expect(await handlers['maintenance.reconcile']({} as Job)).toHaveProperty('healthy');
  });
});
