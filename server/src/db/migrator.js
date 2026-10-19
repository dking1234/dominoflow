import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';
import { pool } from './pool.js';
import { config } from '../config.js';

/** Create the target database when PostgreSQL is up but the database is missing. */
async function ensureDatabase() {
  try {
    await pool.query('SELECT 1');
  } catch (err) {
    if (err.code !== '3D000') throw err; // 3D000 = database does not exist
    const url = new URL(config.databaseUrl);
    const name = decodeURIComponent(url.pathname.slice(1));
    url.pathname = '/postgres';
    const admin = new pg.Client({ connectionString: url.toString() });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${name.replace(/"/g, '""')}"`);
    await admin.end();
    console.log(`created database ${name}`);
  }
}

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

export async function migrate({ quiet = false } = {}) {
  await ensureDatabase();
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const done = new Set((await pool.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = await readFile(path.join(dir, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      await client.query('COMMIT');
      if (!quiet) console.log(`applied ${file}`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`migration ${file} failed: ${err.message}`);
    } finally {
      client.release();
    }
  }
  if (!quiet) console.log('migrations up to date');
}

export function describeDbError(err) {
  const code = err.code || err.errors?.find((e) => e.code)?.code;
  if (code === 'ECONNREFUSED') return 'PostgreSQL is not running on that host/port (ECONNREFUSED).';
  if (code === 'ENOTFOUND') return 'The database host in DATABASE_URL could not be found (ENOTFOUND).';
  if (code === 'ETIMEDOUT') return 'Timed out connecting to PostgreSQL (firewall, wrong host, or server down).';
  if (code === '3D000') return 'The database named in DATABASE_URL does not exist.';
  if (err.code === '28P01') return 'Wrong PostgreSQL username or password (check DATABASE_URL in server/.env).';
  return err.message || err.code || String(err);
}
