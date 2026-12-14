import pg from 'pg';
import { PERMISSIONS, ROLES } from '@marketsphere/shared';
import { migrate } from '../db/migrate.js';

const DEFAULT_TEST_DATABASE_URL =
  'postgres://postgres:postgres@localhost:5432/marketsphere_test';
const ALLOWED_TEST_DB_NAME = 'marketsphere_test';
const ALLOWED_LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1'] as const;
const ALLOWED_TEST_PORTS = new Set([5432, 5433, 5434]);
const DOCKER_HOST_PATTERN = /^[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?$/;
const FORBIDDEN_HOST_TOKENS = ['prod', 'production', 'staging', 'stage', 'live'];

function resolveAllowedDockerHost(raw: string | undefined): string | null {
  if (!raw?.trim()) return null;
  const host = raw.trim().toLowerCase();
  const hostTokens = host.split(/[-_]+/);
  const hasForbiddenToken = FORBIDDEN_HOST_TOKENS.some((token) =>
    host.includes(token)
  );
  if (
    !DOCKER_HOST_PATTERN.test(host) ||
    hasForbiddenToken ||
    !hostTokens.includes('test')
  ) {
    throw new Error(
      `Invalid TEST_DATABASE_DOCKER_HOST "${host}". Must be a single-label, test-only Docker service name with "test" as a distinct component (e.g. "marketsphere-test-db" or "marketsphere_test_db"), without dots, IP addresses, or production-like names.`
    );
  }
  return host;
}

function resolveAllowedPorts(rawExtraPort: string | undefined): Set<number> {
  const ports = new Set(ALLOWED_TEST_PORTS);
  if (!rawExtraPort?.trim()) return ports;
  if (!/^\d+$/.test(rawExtraPort.trim())) {
    throw new Error(
      `Invalid TEST_DATABASE_PORT "${rawExtraPort.trim()}". Expected an integer port number between 1024 and 65535.`
    );
  }
  const extraPort = Number(rawExtraPort.trim());
  if (!Number.isInteger(extraPort) || extraPort < 1024 || extraPort > 65535) {
    throw new Error(
      `Unsafe TEST_DATABASE_PORT "${extraPort}". Expected a non-privileged port between 1024 and 65535.`
    );
  }
  ports.add(extraPort);
  return ports;
}

function validateTestDatabaseUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(
      'Invalid TEST_DATABASE_URL: expected a valid postgres:// or postgresql:// URL.'
    );
  }

  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error(
      `Unsafe test database protocol "${url.protocol}". Only "postgres:" and "postgresql:" are permitted.`
    );
  }

  if (url.search || url.hash) {
    throw new Error(
      'Unsafe TEST_DATABASE_URL: query parameters and URL fragments are not permitted.'
    );
  }

  const dbName = url.pathname.slice(1);
  // SAFETY GUARD: Never allow tests to drop the demo or another database.
  if (dbName !== ALLOWED_TEST_DB_NAME) {
    throw new Error(
      `Unsafe test database: "${dbName}". Only "${ALLOWED_TEST_DB_NAME}" is permitted.`
    );
  }

  const dockerHost = resolveAllowedDockerHost(
    process.env.TEST_DATABASE_DOCKER_HOST
  );
  const allowedHosts = new Set<string>([
    ...ALLOWED_LOCAL_HOSTS,
    ...(dockerHost ? [dockerHost] : [])
  ]);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  if (!host || !allowedHosts.has(host)) {
    throw new Error(
      `Unsafe test database host "${host || '(empty)'}". Only local hosts (${ALLOWED_LOCAL_HOSTS.join(', ')}) or an explicitly configured TEST_DATABASE_DOCKER_HOST are permitted.`
    );
  }

  const allowedPorts = resolveAllowedPorts(process.env.TEST_DATABASE_PORT);
  const portStr = url.port || '5432';
  const port = Number(portStr);
  if (!/^\d+$/.test(portStr) || !allowedPorts.has(port)) {
    throw new Error(
      `Unsafe test database port "${portStr}" on host "${host}". Permitted test ports: ${[...allowedPorts].join(', ')}.`
    );
  }

  return url;
}

export default async function setup() {
  const url = validateTestDatabaseUrl(
    process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL
  );

  const admin = new pg.Client({
    connectionString: Object.assign(new URL(url), {
      pathname: '/postgres'
    }).toString()
  });

  await admin.connect();

  try {
    await admin.query('DROP DATABASE IF EXISTS marketsphere_test WITH (FORCE)');
    await admin.query('CREATE DATABASE marketsphere_test');
  } finally {
    await admin.end();
  }

  await migrate(url.toString(), () => undefined);

  const c = new pg.Client({ connectionString: url.toString() });
  await c.connect();

  try {
    for (const r of ROLES) {
      await c.query('INSERT INTO roles VALUES ($1,$1)', [r]);
    }

    for (const [p, roles] of Object.entries(PERMISSIONS)) {
      await c.query('INSERT INTO permissions(code) VALUES ($1)', [p]);

      for (const r of roles) {
        await c.query(
          'INSERT INTO role_permissions VALUES ($1,$2)',
          [r, p]
        );
      }
    }

    await c.query(
      `INSERT INTO categories(slug, name)
       VALUES ('electronics','Electronics'), ('fashion','Fashion')`
    );

    await c.query(
      `INSERT INTO warehouses(code, name, city)
       VALUES ('WH-A','Warehouse A','Pune'), ('WH-B','Warehouse B','Delhi')`
    );
  } finally {
    await c.end();
  }
}