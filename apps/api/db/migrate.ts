/**
 * Forward-only SQL migrator. Each file runs in its own transaction; applied files are checksummed so an edited,
 * already-applied migration fails loudly instead of silently diverging. An advisory lock prevents concurrent runs
 * (e.g. two API replicas starting at once).
 *
 * Safety rules (see docs/database/migration-baseline.md):
 *  - Refuses a database that already has application tables but no migration history (untracked/provisioned
 *    manually). Such a database must be baselined with `npm run db:baseline` first; nothing is created or changed.
 *  - Refuses Neon pooled ("-pooler") endpoints: session advisory locks need a direct connection.
 *  - `--status` is read-only: it reports applied/pending migrations and never creates or alters anything.
 *  - Logs host/database only, never credentials.
 *
 * Usage:  tsx db/migrate.ts            apply pending migrations
 *         tsx db/migrate.ts --status   read-only status report
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import {
  TRACKING_DDL, UntrackedDatabaseError, acquireMigrationLock, assertDirectConnection, describeTarget,
  inspectState, migrationChecksum, resolveDbDir, MIGRATION_LOCK_ID
} from './lib/safety.js';

export interface MigrationFile { version: string; sql: string; checksum: string }

export function loadMigrations(): MigrationFile[] {
  const dir = resolveDbDir('migrations');
  return readdirSync(dir).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort().map((version) => {
    const sql = readFileSync(path.join(dir, version), 'utf8');
    return { version, sql, checksum: migrationChecksum(sql) };
  });
}

export interface MigrateOptions { status?: boolean }
export interface MigrateResult { applied: string[]; pending: string[]; upToDate: string[] }

export async function migrate(databaseUrl = process.env.DATABASE_URL!, log: (m: string) => void = console.log, opts: MigrateOptions = {}): Promise<MigrateResult> {
  const target = describeTarget(databaseUrl);
  assertDirectConnection(target);
  log(`migrate: target ${target.label}${opts.status ? ' (status, read-only)' : ''}`);
  const files = loadMigrations();
  const client = new pg.Client({ connectionString: databaseUrl, application_name: 'marketsphere-migrate' });
  client.on('notice', (n) => log(`migrate: notice: ${n.message}`));
  await client.connect();
  const result: MigrateResult = { applied: [], pending: [], upToDate: [] };
  let locked = false;
  try {
    if (opts.status) await client.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY');
    else { await acquireMigrationLock(client, log); locked = true; }

    // Inspect BEFORE creating anything: an untracked but populated schema must be baselined, not migrated.
    const state = await inspectState(client);
    if (state.appTables > 0 && state.trackedRows === 0) throw new UntrackedDatabaseError(target, state);

    let applied = new Map<string, string>();
    if (state.trackingTable) {
      applied = new Map((await client.query('SELECT version, checksum FROM schema_migrations')).rows.map((r) => [r.version, r.checksum]));
    } else if (!opts.status) {
      await client.query(TRACKING_DDL); // fresh, empty database
      log('migrate: created schema_migrations (empty database)');
    }
    if (state.trackingTable && !opts.status) await client.query(TRACKING_DDL); // additive columns for older installs

    for (const known of applied.keys()) if (!files.some((f) => f.version === known)) log(`migrate: WARNING ${known} is recorded as applied but its file is missing from the repository`);

    for (const f of files) {
      const recorded = applied.get(f.version);
      if (recorded !== undefined) {
        if (recorded !== f.checksum) throw new Error(`Migration ${f.version} was modified after being applied (recorded ${recorded.slice(0, 12)}..., file ${f.checksum.slice(0, 12)}...). Create a new migration instead.`);
        result.upToDate.push(f.version);
        continue;
      }
      if (opts.status) { result.pending.push(f.version); continue; }
      await client.query('BEGIN');
      try {
        await client.query(`SET LOCAL lock_timeout = '15s'`);
        await client.query(f.sql);
        await client.query(`INSERT INTO schema_migrations(version, checksum, applied_via) VALUES ($1,$2,'runner')`, [f.version, f.checksum]);
        await client.query('COMMIT');
        result.applied.push(f.version);
        log(`migrate: applied ${f.version}`);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${f.version} failed and was rolled back: ${(e as Error).message}`);
      }
    }
    if (opts.status) {
      for (const v of result.upToDate) log(`  applied  ${v}`);
      for (const v of result.pending) log(`  PENDING  ${v}`);
      log(`migrate: ${result.upToDate.length} applied, ${result.pending.length} pending (no changes made)`);
    } else {
      log(`migrate: ${result.applied.length} applied now, ${result.upToDate.length} already up to date`);
    }
    return result;
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]).catch(() => undefined);
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const status = process.argv.includes('--status');
  migrate(process.env.DATABASE_URL, console.log, { status })
    .then(() => { if (!status) console.log('migrations up to date'); })
    .catch((e) => { console.error(`migrate: ERROR ${e.message}`); process.exit(1); });
}
