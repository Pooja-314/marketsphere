/**
 * DEVELOPER TOOL — LOCAL ONLY. Regenerates expected-schema.v1.json by replaying migrations 001-003 into
 * temporary scratch databases (one per known historical version of 002_ai.sql) and recording the schema
 * fingerprint + object list. Refuses any non-local host. Creates and drops ONLY its own ms_baseline_gen_* databases.
 *
 * Usage: SCRATCH_ADMIN_URL=postgres://postgres:postgres@localhost:5432/postgres tsx db/baseline/generate-expected.ts
 * Requires git (reads historical file versions) and the citext, pg_trgm and vector extensions.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { describeTarget, migrationChecksum } from '../lib/safety.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRel = (p: string) => `apps/api/db/migrations/${p}`;
const gitShow = (rev: string, p: string) => execFileSync('git', ['show', `${rev}:${repoRel(p)}`], { encoding: 'utf8' });

// Known historical versions of the baseline migrations. 001 and 003 never changed; 002 changed once (access_scope CHECK).
const VARIANTS = {
  '002-current': { description: '002_ai.sql as of aa86577 (access_scope includes SELLER_ALL)', revs: { '001_init.sql': '34def75', '002_ai.sql': 'aa86577', '003_feeds.sql': '34def75' } },
  '002-original': { description: '002_ai.sql as of 34def75 (access_scope without SELLER_ALL)', revs: { '001_init.sql': '34def75', '002_ai.sql': '34def75', '003_feeds.sql': '34def75' } }
} as const;

async function main() {
  const adminUrl = process.env.SCRATCH_ADMIN_URL;
  const t = describeTarget(adminUrl);
  if (!t.isLocal) throw new Error(`generate-expected only runs against a local scratch server (got ${t.host})`);
  const fpSql = readFileSync(path.join(here, 'schema-fingerprint.sql'), 'utf8');
  const itemsSql = fpSql.split('-- @@END_OF_ITEMS_CTE@@')[0] + '\nSELECT category, item FROM items ORDER BY category, item COLLATE "C"';
  const admin = new pg.Client({ connectionString: adminUrl }); await admin.connect();
  const out: any = { version: 1, scope: 'Schema produced by migrations 001_init.sql, 002_ai.sql, 003_feeds.sql (before 004).', variants: {} };
  try {
    for (const [name, v] of Object.entries(VARIANTS)) {
      const db = `ms_baseline_gen_${name.replace(/\W/g, '_')}`;
      await admin.query(`DROP DATABASE IF EXISTS ${db}`); await admin.query(`CREATE DATABASE ${db}`);
      const u = new URL(adminUrl!); u.pathname = `/${db}`;
      const c = new pg.Client({ connectionString: u.toString() }); await c.connect();
      const checksums: Record<string, string> = {};
      try {
        for (const [file, rev] of Object.entries(v.revs)) { const sql = gitShow(rev, file); checksums[file] = migrationChecksum(sql); await c.query(sql); }
        const fp = (await c.query(fpSql)).rows;
        const items = (await c.query(itemsSql)).rows;
        out.serverVersion ??= (await c.query('SHOW server_version')).rows[0].server_version;
        out.variants[name] = {
          description: v.description, sourceRevisions: v.revs, fileChecksums: checksums,
          fingerprint: Object.fromEntries(fp.filter((r) => r.objects !== null && !['schema_migrations_present'].includes(r.category)).map((r) => [r.category, { objects: Number(r.objects), md5: r.fingerprint }])),
          items: items.reduce((acc: Record<string, string[]>, r) => { (acc[r.category] ??= []).push(r.item); return acc; }, {})
        };
      } finally { await c.end(); await admin.query(`DROP DATABASE IF EXISTS ${db}`); }
    }
  } finally { await admin.end(); }
  writeFileSync(path.join(here, 'expected-schema.v1.json'), JSON.stringify(out, null, 1) + '\n');
  console.log('wrote expected-schema.v1.json for', Object.keys(out.variants).join(', '));
}
main().catch((e) => { console.error(e.message); process.exit(1); });
