import pg from 'pg';
import { config } from '../config.js';
import { logger } from './logger.js';

// BIGINT (int8) -> JS number. Safe: all money values are < 2^53 minor units.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

export const pool = new pg.Pool({
  connectionString: config.DATABASE_URL,
  max: Number(process.env.DB_POOL_MAX ?? 20),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 15_000
});
// Log only message + SQLSTATE: the raw error carries the pg client object (connection parameters).
pool.on('error', (err: any) => logger.error({ err: { message: err.message, code: err.code } }, 'pg pool error'));

export type Db = pg.Pool | pg.PoolClient;

export async function query<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = [], db: Db = pool) {
  return db.query<T>(text, params);
}

/**
 * Run fn inside a transaction. Serialization failures and deadlocks (40001/40P01) are retried
 * with bounded backoff because the whole unit of work is re-executed atomically.
 */
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>, retries = 3): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err: any) {
      await client.query('ROLLBACK').catch(() => undefined);
      if ((err?.code === '40001' || err?.code === '40P01') && attempt < retries) {
        await new Promise((r) => setTimeout(r, 20 * 2 ** attempt + Math.random() * 20));
        continue;
      }
      throw err;
    } finally {
      client.release();
    }
  }
}
