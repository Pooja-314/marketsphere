import pg from 'pg';
import { PERMISSIONS, ROLES } from '@marketsphere/shared';
import { migrate } from '../db/migrate.js';

export default async function setup() {
  const url = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/marketsphere_test');
  const dbName = url.pathname.slice(1);
  const admin = new pg.Client({ connectionString: Object.assign(new URL(url), { pathname: '/postgres' }).toString() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  await migrate(url.toString(), () => undefined);
  const c = new pg.Client({ connectionString: url.toString() });
  await c.connect();
  for (const r of ROLES) await c.query(`INSERT INTO roles VALUES ($1,$1)`, [r]);
  for (const [p, roles] of Object.entries(PERMISSIONS)) { await c.query(`INSERT INTO permissions(code) VALUES ($1)`, [p]); for (const r of roles) await c.query(`INSERT INTO role_permissions VALUES ($1,$2)`, [r, p]); }
  await c.query(`INSERT INTO categories(slug, name) VALUES ('electronics','Electronics'), ('fashion','Fashion')`);
  await c.query(`INSERT INTO warehouses(code, name, city) VALUES ('WH-A','Warehouse A','Pune'), ('WH-B','Warehouse B','Delhi')`);
  await c.end();
}
