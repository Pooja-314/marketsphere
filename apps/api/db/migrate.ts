/**
 * Forward-only SQL migrator. Each file runs in its own transaction; applied files are checksummed so an edited,
 * already-applied migration fails loudly instead of silently diverging. Advisory lock prevents concurrent runs
 * (e.g. two API replicas starting at once).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export async function migrate(databaseUrl = process.env.DATABASE_URL!, log = console.log) {
  const dir = [path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'migrations'), path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../db/migrations')]
    .find((d) => { try { readdirSync(d); return true; } catch { return false; } })!;
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock(727001)');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const applied = new Map((await client.query('SELECT version, checksum FROM schema_migrations')).rows.map((r) => [r.version, r.checksum]));
    for (const file of readdirSync(dir).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort()) {
      const sql = readFileSync(path.join(dir, file), 'utf8');
      const sum = createHash('sha256').update(sql).digest('hex');
      if (applied.has(file)) {
        if (applied.get(file) !== sum) throw new Error(`Migration ${file} was modified after being applied. Create a new migration instead.`);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(version, checksum) VALUES ($1,$2)', [file, sum]);
        await client.query('COMMIT');
        log(`applied ${file}`);
      } catch (e) { await client.query('ROLLBACK'); throw new Error(`Migration ${file} failed: ${(e as Error).message}`); }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(727001)').catch(() => undefined);
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  migrate().then(() => { console.log('migrations up to date'); }).catch((e) => { console.error(e.message); process.exit(1); });
}
