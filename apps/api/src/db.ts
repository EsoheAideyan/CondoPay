/**
 * Database connection module.
 *
 * Creates a shared connection pool (config comes from the validated env).
 * All route handlers import `pool` from here instead of opening new connections.
 */

import pg from 'pg';
import { env, isProduction } from './env.js';
import { logger } from './logger.js';

// Presence/format already validated at startup (env.ts)
const connectionString = env.DATABASE_URL;

/** Render / managed Postgres often require SSL for external connections. */
const useSsl =
  env.PGSSLMODE === 'require' ||
  connectionString.includes('sslmode=require') ||
  (isProduction && connectionString.includes('render.com'));

/**
 * Pool reuses connections across requests — more efficient than
 * connecting/disconnecting on every API call.
 */
export const pool = new pg.Pool({
  connectionString,
  ssl: useSsl ? { rejectUnauthorized: false } : undefined,
});

// An idle pooled client can error (e.g. DB restart). Without a listener,
// Node treats this as an unhandled 'error' event and crashes the process.
pool.on('error', (err) => {
  logger.error({ err }, 'Unexpected Postgres pool error');
});

/**
 * Run `fn` inside a transaction on a dedicated client.
 * Commits if `fn` resolves; rolls back and rethrows if it throws, so the
 * central error handler sends the response. The client is always released.
 */
export async function withTransaction<T>(
  fn: (client: pg.PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    // If the connection itself died, ROLLBACK fails too — keep the original error.
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
