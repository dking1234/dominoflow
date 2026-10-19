import pg from 'pg';
import { config } from '../config.js';

// Return numeric columns as JS numbers (progress, threshold).
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
// bigint ids/sums as numbers (safe for our ranges).
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

export const pool = new pg.Pool({ connectionString: config.databaseUrl });
// An idle client losing its connection (Postgres restarted, laptop slept) emits 'error' on the pool;
// without a listener Node treats it as unhandled and the whole API crashes. Log it; the pool reconnects.
pool.on('error', (err) => console.error('[db] idle connection lost:', err.message));

/** Run fn inside a transaction; fn receives a client. */
export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
