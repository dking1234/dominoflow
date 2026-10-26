// Sign in with Google / Microsoft (provider faked).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.VERIFY_EMAIL = 'false';
process.env.GOOGLE_CLIENT_ID = 'gid';
process.env.GOOGLE_CLIENT_SECRET = 'gsecret';
process.env.MICROSOFT_CLIENT_ID = 'mid';
process.env.MICROSOFT_CLIENT_SECRET = 'msecret';
// Fake the providers' token endpoints: the id token carries whatever the test puts in `nextClaims`.
let nextClaims = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.startsWith('https://oauth2.googleapis.com/') || u.startsWith('https://login.microsoftonline.com/')) {
    const body = new URLSearchParams(opts.body);
    if (!body.get('code_verifier')) return new Response(JSON.stringify({ error: 'invalid_request' }), { status: 400 });
    const jwt = ['e30', Buffer.from(JSON.stringify(nextClaims)).toString('base64url'), 'sig'].join('.');
    return new Response(JSON.stringify({ id_token: jwt, access_token: 'x' }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return realFetch(url, opts);
};
const { pool } = await import('../src/db/pool.js');
const { migrate } = await import('../src/db/migrator.js');
const { createApp } = await import('../src/app.js');

let server;
let origin;
before(async () => {
  await migrate({ quiet: true });
  server = http.createServer(createApp()).listen(0);
  origin = `http://127.0.0.1:${server.address().port}/api/v1`;
});
after(async () => {
  server.close();
  await pool.end();
});
const call = async (method, p, token, json) => {
  const r = await fetch(`${origin}${p}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: json ? JSON.stringify(json) : undefined });
  return { status: r.status, data: r.status === 204 ? null : await r.json() };
};
const s = () => `${Date.now()}${Math.floor(Math.random() * 1e5)}`;


const web = () => origin.replace('/api/v1', '');
async function signInWith(provider, claims, body = {}, token = null) {
  const b = await call('POST', token ? `/auth/oauth/${provider}/link` : `/auth/oauth/${provider}/begin`, token, body);
  assert.equal(b.status, 200, JSON.stringify(b.data));
  const q = new URL(b.data.url).searchParams;
  nextClaims = { aud: provider === 'google' ? 'gid' : 'mid', nonce: q.get('nonce'), exp: Math.floor(Date.now() / 1000) + 600, ...claims };
  const cb = await realFetch(`${web()}/api/v1/auth/oauth/${provider}/callback?code=abc&state=${q.get('state')}`, { redirect: 'manual' });
  if (b.data.poll) {
    assert.equal(cb.status, 200);
    return call('POST', '/auth/oauth/finish', null, { code: b.data.poll });
  }
  assert.equal(cb.status, 302);
  const code = cb.headers.get('location').split('#oauth=')[1];
  return call('POST', '/auth/oauth/finish', null, { code });
}

test('Google: new account, then the same account again; unverified email refused', async () => {
  const cfg = (await call('GET', '/auth/config')).data;
  assert.deepEqual(cfg.oauth.map((p) => p.id), ['google', 'microsoft']);
  const email = `gg-${s()}@gmail.com`;
  const sub = `g-${s()}`;
  const r = await signInWith('google', { sub, email, email_verified: true, name: 'Gwen Google' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.token);
  assert.equal(r.data.created, true);
  assert.equal(r.data.user.name, 'Gwen Google');
  const again = await signInWith('google', { sub, email, email_verified: true });
  assert.equal(again.data.user.id, r.data.user.id);
  assert.equal(again.data.created, false);
  const bad = await signInWith('google', { sub: `g-${s()}`, email: `nv-${s()}@x.io`, email_verified: false });
  assert.equal(bad.status, 403);
  assert.match(JSON.stringify(bad.data), /oauth_unverified/);
  // a code works once
  assert.equal((await call('POST', '/auth/oauth/finish', null, { code: 'x'.repeat(43) })).data.pending, true);
});

test('existing password account: Google with the same verified email signs in; Microsoft work account must be connected first', async () => {
  const email = `pw-${s()}@corp.io`;
  const reg = (await call('POST', '/auth/register', null, { name: 'Paula Pw', email, password: 'Tester-pass-2026' })).data;
  const g = await signInWith('google', { sub: `g-${s()}`, email, email_verified: true });
  assert.equal(g.data.user.id, reg.user.id);
  // Microsoft work tenant without a verified-domain flag: refused (the email claim can be changed by tenant admins)
  const ms = await signInWith('microsoft', { sub: 'x', oid: `o-${s()}`, tid: 'some-tenant', email });
  assert.equal(ms.status, 403);
  // ...but connecting it from the signed-in account works, and then it signs in
  const oid = `o-${s()}`;
  const link = await signInWith('microsoft', { sub: 'x', oid, tid: 'some-tenant', email }, { desktop: true }, reg.token);
  assert.equal(link.data.linked, 'Microsoft');
  const ms2 = await signInWith('microsoft', { sub: 'x', oid, tid: 'some-tenant', email }, { desktop: true });
  assert.equal(ms2.data.user.id, reg.user.id);
  const ids = (await call('GET', '/auth/identities', reg.token)).data.identities.map((i) => i.provider);
  assert.deepEqual(ids, ['google', 'microsoft']);
  await call('DELETE', '/auth/identities/microsoft', reg.token);
  assert.equal((await signInWith('microsoft', { sub: 'x', oid, tid: 'some-tenant', email })).status, 403);
  // nonce mismatch is refused
  const b = (await call('POST', '/auth/oauth/google/begin', null, {})).data;
  nextClaims = { aud: 'gid', nonce: 'wrong', sub: 'z', email, email_verified: true };
  const st = new URL(b.url).searchParams.get('state');
  const cb = await realFetch(`${web()}/api/v1/auth/oauth/google/callback?code=abc&state=${st}`, { redirect: 'manual' });
  const r = await call('POST', '/auth/oauth/finish', null, { code: cb.headers.get('location').split('#oauth=')[1] });
  assert.equal(r.status, 400);
});
