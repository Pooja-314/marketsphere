import { query, type Db } from './db.js';

/** Write a domain event in the caller's transaction. dedupe_key makes repeated emission a no-op. */
export async function emit(db: Db, topic: string, payload: Record<string, unknown>, dedupeKey: string) {
  await query(
    `INSERT INTO outbox_events(topic, payload, dedupe_key) VALUES ($1,$2,$3) ON CONFLICT (dedupe_key) DO NOTHING`,
    [topic, payload, dedupeKey], db
  );
}

export async function notify(db: Db, userId: string, template: string, subject: string, body: string, dedupeKey: string) {
  const r = await query<{ id: string }>(
    `INSERT INTO notifications(user_id, channel, template, subject, body, dedupe_key)
     VALUES ($1,'EMAIL',$2,$3,$4,$5) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    [userId, template, subject, body, dedupeKey], db
  );
  if (r.rows[0]) await emit(db, 'notification.send', { notificationId: r.rows[0].id }, `notify:${r.rows[0].id}`);
}
