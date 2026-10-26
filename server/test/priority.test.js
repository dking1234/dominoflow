// Priority: set when creating, change any time (even after work starts), ranks "do next", and chat understands it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.AI_PROVIDER = 'none';
const { pool } = await import('../src/db/pool.js');
const { migrate } = await import('../src/db/migrator.js');
const { createApp } = await import('../src/app.js');
const { snapshot, ruleReply } = await import('../src/ai/assistant.js');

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
const call = async (method, p, token, json) => {
  const r = await fetch(`${origin}${p}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: json ? JSON.stringify(json) : undefined });
  return { status: r.status, data: r.status === 204 ? null : await r.json() };
};

test('priority: default normal, set on create, editable after start, rejects junk', async () => {
  const reg = await call('POST', '/api/v1/auth/register', null, { name: 'Pri Ority', email: `p-${Date.now()}@t.io`, password: 'Tester-pass-2026' });
  const t = reg.data.token;
  const plain = await call('POST', '/api/v1/dominoes', t, { title: 'Plain' });
  assert.equal(plain.data.domino.priority, 'normal');
  const urgent = await call('POST', '/api/v1/dominoes', t, { title: 'Fire', priority: 'urgent' });
  assert.equal(urgent.data.domino.priority, 'urgent');
  assert.equal((await call('POST', '/api/v1/dominoes', t, { title: 'Bad', priority: 'mega' })).status, 422);
  await call('POST', `/api/v1/dominoes/${plain.data.domino.id}/start`, t);
  const changed = await call('PATCH', `/api/v1/dominoes/${plain.data.domino.id}`, t, { priority: 'low' });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.domino.priority, 'low');
  const list = await call('GET', '/api/v1/dominoes', t);
  assert.equal(list.data.dominoes.find((d) => d.title === 'Fire').priority, 'urgent');
});

test('priority moves a task up "do next"', async () => {
  const reg = await call('POST', '/api/v1/auth/register', null, { name: 'Next Best', email: `n-${Date.now()}@t.io`, password: 'Tester-pass-2026' });
  const t = reg.data.token;
  await call('POST', '/api/v1/dominoes', t, { title: 'Ordinary', effortEstMin: 30 });
  await call('POST', '/api/v1/dominoes', t, { title: 'Also ordinary', effortEstMin: 30 });
  await call('POST', '/api/v1/dominoes', t, { title: 'Boss asked', effortEstMin: 30, priority: 'urgent' });
  await call('POST', '/api/v1/dominoes', t, { title: 'Someday', effortEstMin: 30, priority: 'low' });
  const next = (await call('GET', '/api/v1/me/next', t)).data.next;
  assert.equal(next[0].title, 'Boss asked');
  assert.match(next[0].reason, /urgent priority/);
  assert.ok(!next.slice(0, 3).some((n) => n.title === 'Someday'));
});

test('chat: "add urgent task …" and "… high priority" set priority and keep it out of the title', async () => {
  const reg = await call('POST', '/api/v1/auth/register', null, { name: 'Chat Pri', email: `c-${Date.now()}@t.io`, password: 'Tester-pass-2026' });
  const me = (await call('GET', '/api/v1/auth/me', reg.data.token)).data.user;
  const snap = await snapshot(pool, { orgId: me.orgId, userId: me.id });
  const a = ruleReply(snap, 'add urgent task call the bank tomorrow').actions[0];
  assert.equal(a.priority, 'urgent');
  assert.equal(a.title, 'Call the bank');
  const b = ruleReply(snap, 'add task send the report, high priority').actions[0];
  assert.equal(b.priority, 'high');
  assert.equal(b.title, 'Send the report');
  const c = ruleReply(snap, 'add task tidy the shelf').actions[0];
  assert.equal(c.priority, undefined);
});
