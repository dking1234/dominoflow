// Profile photos: upload, shown on dominoes and people, replaced, removed; only real images.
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

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 2)]);
const call = async (method, path, { token, json, raw } = {}) => {
  const r = await fetch(`${origin}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'content-type': raw ? 'application/octet-stream' : 'application/json',
    },
    body: raw ?? (json ? JSON.stringify(json) : undefined),
  });
  const type = r.headers.get('content-type') || '';
  return { status: r.status, headers: r.headers, data: r.status === 204 ? null : type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
};

test('upload a photo; it shows on the people list and on dominoes; replace and remove it', async () => {
  const email = `pic-${Date.now()}@t.io`;
  const reg = await call('POST', '/api/v1/auth/register', { json: { name: 'Pia', email, password: 'Tester-pass-2026', orgName: 'Pics' } });
  const token = reg.data.token;
  assert.equal(reg.data.user.avatar, null);

  assert.equal((await call('PUT', '/api/v1/me/avatar', { token, raw: Buffer.from('<svg onload=alert(1)>') })).status, 422);
  assert.equal((await call('PUT', '/api/v1/me/avatar', { raw: PNG })).status, 401);

  const up = await call('PUT', '/api/v1/me/avatar', { token, raw: PNG });
  assert.equal(up.status, 200);
  assert.match(up.data.avatar, /^\/api\/v1\/avatars\/[a-f0-9]{40}$/);

  // Loads without a token, as an image, cached.
  const img = await call('GET', up.data.avatar);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.match(img.headers.get('cache-control'), /immutable/);
  assert.deepEqual(img.data, PNG);

  const me = await call('GET', '/api/v1/auth/me', { token });
  assert.equal(me.data.user.avatar, up.data.avatar);
  const people = await call('GET', '/api/v1/users', { token });
  assert.equal(people.data.users[0].avatar, up.data.avatar);
  const d = (await call('POST', '/api/v1/dominoes', { token, json: { title: 'Pic test' } })).data.domino;
  await call('PUT', `/api/v1/dominoes/${d.id}/assignees`, { token, json: { userIds: [reg.data.user.id] } });
  const row = (await call('GET', '/api/v1/dominoes', { token })).data.dominoes.find((x) => x.id === d.id);
  assert.equal(row.owner_avatar, up.data.avatar);
  assert.equal(row.assignees[0].avatar, up.data.avatar);

  // A new photo gets a new link; the old one stops working.
  const again = await call('PUT', '/api/v1/me/avatar', { token, raw: JPG });
  assert.notEqual(again.data.avatar, up.data.avatar);
  assert.equal((await call('GET', up.data.avatar)).status, 404);
  assert.equal((await call('GET', again.data.avatar)).headers.get('content-type'), 'image/jpeg');

  assert.equal((await call('DELETE', '/api/v1/me/avatar', { token })).status, 204);
  assert.equal((await call('GET', again.data.avatar)).status, 404);
  assert.equal((await call('GET', '/api/v1/auth/me', { token })).data.user.avatar, null);
  assert.equal((await call('GET', '/api/v1/avatars/..%2F..%2Fetc')).status, 404);
});
