// /health reports the database and (with ?deep=1) the AI provider, so connectivity problems are visible.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool } from '../src/db/pool.js';
import { migrate, describeDbError } from '../src/db/migrator.js';
import { createApp } from '../src/app.js';


let server;
let base;
before(async () => {
  await migrate({ quiet: true });
  server = http.createServer(createApp()).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.close();
  await pool.end();
});

test('health: database up, migrations recorded, AI only probed on ?deep=1', async () => {
  const quick = await (await fetch(`${base}/health`)).json();
  assert.equal(quick.ok, true);
  assert.equal(quick.db.ok, true);
  assert.match(quick.db.latestMigration, /\.sql$/);
  assert.equal(quick.ai, undefined);

  const saved = process.env.AI_PROVIDER;
  process.env.AI_PROVIDER = 'none';
  const deep = await (await fetch(`${base}/health?deep=1`)).json();
  if (saved === undefined) delete process.env.AI_PROVIDER;
  else process.env.AI_PROVIDER = saved;
  assert.equal(deep.ai.ok, true);
});

test('database errors are explained, including Node AggregateError from dual-stack localhost', () => {
  const agg = Object.assign(new AggregateError([Object.assign(new Error('x'), { code: 'ECONNREFUSED' })]), {});
  assert.match(describeDbError(agg), /not running/);
  assert.match(describeDbError({ code: '28P01' }), /password/);
});
