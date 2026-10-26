// Named executions: each execution of a multi-execution domino says what it is, and shows what was done.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrator.js';
import { createApp } from '../src/app.js';

let server;
let origin;
before(async () => {
  await migrate({ quiet: true });
  server = http.createServer(createApp()).listen(0);
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.close();
  await pool.end();
});

const call = async (method, path, token, json) => {
  const r = await fetch(`${origin}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: json ? JSON.stringify(json) : undefined,
  });
  return { status: r.status, data: r.status === 204 ? null : await r.json() };
};

test('steps name each execution; logging records the step (or a note); the list shows them', async () => {
  const reg = await fetch(`${origin}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Eli', email: `ex-${Date.now()}@t.io`, password: 'Tester-pass-2026', orgName: 'Ex' }),
  }).then((r) => r.json());
  const t = reg.token;
  const get = async (id) => (await call('GET', '/api/v1/dominoes', t)).data.dominoes.find((d) => d.id === id);

  // Three named steps on a 1-execution create → three executions.
  const made = await call('POST', '/api/v1/dominoes', t, { title: 'Interview farmers', execSteps: ['Farmer A', ' Farmer B ', 'Farmer C', ''] });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const id = (made.data.domino ?? made.data.result ?? made.data).id;
  let d = await get(id);
  assert.equal(d.exec_required, 3);
  assert.deepEqual(d.exec_steps, ['Farmer A', 'Farmer B', 'Farmer C']);
  assert.equal(d.executions, null);

  await call('POST', `/api/v1/dominoes/${id}/executions`, t, {});
  await call('POST', `/api/v1/dominoes/${id}/executions`, t, { note: 'Farmer B (by phone)' });
  d = await get(id);
  assert.equal(d.exec_done, 2);
  assert.deepEqual(d.executions.map((e) => e.note), ['Farmer A', 'Farmer B (by phone)']);
  assert.equal(d.executions[0].by, 'Eli');

  // Renaming steps after work started keeps the count.
  const p = await call('PATCH', `/api/v1/dominoes/${id}`, t, { execSteps: ['Farmer A', 'Farmer B', 'Farmer C', 'Farmer D'] });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  d = await get(id);
  assert.equal(d.exec_required, 3);
  assert.equal(d.exec_steps.length, 4);
});
