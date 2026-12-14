/**
 * Shared safety helpers for the migration runner, the baseline tool and the seed.
 * Nothing here ever prints credentials: targets are described by host + database name only.
 */
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';

export const MIGRATION_LOCK_ID = 727001;
const here = path.dirname(fileURLToPath(import.meta.url)); // db/lib (tsx) or dist/db/lib (compiled)

/** First existing directory among candidates relative to db/ (works for tsx sources and compiled dist/). */
export function resolveDbDir(sub: string): string {
  const candidates = [path.resolve(here, '..', sub), path.resolve(here, '../../../db', sub)];
  const found = candidates.find((d) => { try { readdirSync(d); return true; } catch { return false; } });
  if (!found) throw new Error(`Cannot locate db/${sub} (looked in: ${candidates.join(', ')})`);
  return found;
}

export const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'postgres', 'db']);

export interface Target { host: string; port: string; database: string; isLocal: boolean; isPooler: boolean; label: string }

export function describeTarget(databaseUrl: string | undefined): Target {
  if (!databaseUrl) throw new Error('DATABASE_URL is not set');
  let u: URL;
  try { u = new URL(databaseUrl); } catch { throw new Error('DATABASE_URL is not a valid URL (value not shown)'); }
  const host = u.hostname.toLowerCase();
  const database = decodeURIComponent(u.pathname.replace(/^\//, '')) || '(default)';
  const port = u.port || '5432';
  return {
    host, port, database,
    isLocal: LOCAL_HOSTS.has(host),
    // Neon pooled endpoints contain "-pooler" (PgBouncer, transaction mode). Session advisory locks are not reliable there.
    isPooler: /-pooler(\.|$)/.test(host),
    label: `${host}:${port}/${database}`
  };
}

/** Migrations/baseline must hold a session-level advisory lock, which PgBouncer transaction pooling cannot guarantee. */
export function assertDirectConnection(t: Target, envFlag = 'MIGRATE_ALLOW_POOLER') {
  if (t.isPooler && process.env[envFlag] !== 'true') {
    throw new Error(`Refusing to run against a pooled endpoint (${t.host}). Use the DIRECT Neon connection string ` +
      `(host without "-pooler") for migrations. Override only if you understand the risk: ${envFlag}=true`);
  }
}

/** Checksum of a migration file. CRLF is normalised so a Windows checkout produces the same checksum as Linux. */
export const migrationChecksum = (sql: string) => createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');

export async function acquireMigrationLock(client: pg.Client, log: (m: string) => void, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [MIGRATION_LOCK_ID]);
    if (rows[0].ok) return;
    if (Date.now() > deadline) throw new Error(`Could not acquire migration lock ${MIGRATION_LOCK_ID} within ${timeoutMs / 1000}s (another migration running?)`);
    log(`waiting for migration lock ${MIGRATION_LOCK_ID}...`);
    await new Promise((r) => setTimeout(r, 2_000));
  }
}

export interface DbState { trackingTable: boolean; trackedRows: number; appTables: number }

/** Read-only inspection: does schema_migrations exist, how many rows, how many application tables exist. */
export async function inspectState(client: pg.Client): Promise<DbState> {
  const { rows } = await client.query(`
    SELECT to_regclass('public.schema_migrations') IS NOT NULL AS tracking,
           (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND c.relname <> 'schema_migrations') AS app_tables`);
  const trackingTable = rows[0].tracking as boolean;
  const trackedRows = trackingTable ? Number((await client.query('SELECT count(*) FROM schema_migrations')).rows[0].count) : 0;
  return { trackingTable, trackedRows, appTables: rows[0].app_tables };
}

/** Tracking-table DDL shared by the runner and the baseline tool (additive, idempotent). */
export const TRACKING_DDL = `
  CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());
  ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS applied_via TEXT NOT NULL DEFAULT 'runner';
  ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS notes TEXT;`;

export class UntrackedDatabaseError extends Error {
  constructor(t: Target, s: DbState) {
    super(`Database ${t.label} already contains ${s.appTables} application tables but has ` +
      (s.trackingTable ? 'an EMPTY schema_migrations table' : 'NO schema_migrations table') +
      `. Refusing to run migrations: they would re-execute against an existing schema.\n` +
      `Next step (read-only): npm run db:baseline -- --check`);
  }
}
