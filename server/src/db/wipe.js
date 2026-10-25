// Delete ALL DominoFlow data: every account, workspace, task, chat, file and queued job.
// The tables stay (migrations are kept), so the app starts fresh: the first person to sign up creates a workspace.
//
//   npm run db:wipe -- --yes            (from the project folder)
//
// Stop the server first. There is no undo; back up with pg_dump if you might need the data again.
import fs from 'node:fs/promises';
import { pool } from './pool.js';
import { config } from '../config.js';

const KEEP = new Set(['schema_migrations']);

export async function wipe({ db = pool, uploads = config.uploadDir, redisUrl = process.env.REDIS_URL, log = console.log } = {}) {
  const tables = (await db.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename")).rows
    .map((r) => r.tablename)
    .filter((t) => !KEEP.has(t));
  if (tables.length) await db.query(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
  log(`Emptied ${tables.length} tables.`);

  let files = 0;
  try {
    for (const entry of await fs.readdir(uploads)) {
      await fs.rm(`${uploads}/${entry}`, { recursive: true, force: true });
      files += 1;
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  log(`Removed ${files} item(s) from the uploads folder.`);

  if (redisUrl) {
    try {
      const { default: IORedis } = await import('ioredis');
      const r = new IORedis(redisUrl, { maxRetriesPerRequest: 1, lazyConnect: true, connectTimeout: 3000 });
      await r.connect();
      let n = 0;
      let cursor = '0';
      do {
        const [next, keys] = await r.scan(cursor, 'MATCH', 'bull:*', 'COUNT', 500);
        cursor = next;
        if (keys.length) n += await r.del(...keys);
      } while (cursor !== '0');
      await r.quit();
      log(`Cleared ${n} queued-job key(s) from Redis.`);
    } catch (err) {
      log(`Redis not cleared (${err.message}); old reminders may still fire once and be skipped.`);
    }
  }
  return { tables: tables.length, files };
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
  if (!process.argv.includes('--yes')) {
    console.log('This deletes EVERY account, workspace, task, chat message, attachment and queued job.');
    console.log('Stop the server, then run:  npm run db:wipe -- --yes');
    process.exit(1);
  }
  wipe()
    .then(() => {
      console.log('\nDone. Start the server and create the first account (it becomes the admin of the workspace it names).');
      return pool.end();
    })
    .catch((err) => {
      console.error(`Wipe failed: ${err.message}`);
      process.exit(1);
    });
}
