// Custom fields and stages.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.VERIFY_EMAIL = 'false';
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

test('fields: admins define them; people fill them; values are checked by type; shown on the board', async () => {
  const a = (await call('POST', '/auth/register', null, { name: 'Fay Fields', email: `ff-${s()}@t.io`, password: 'Tester-pass-2026', orgName: `F ${s()}` })).data;
  const t = a.token;
  assert.equal((await call('POST', '/fields', t, { name: 'Region', type: 'choice' })).data.code, 'options');
  const region = (await call('POST', '/fields', t, { name: 'Region', type: 'choice', options: ['Dodoma', 'Arusha'] })).data.field;
  const cost = (await call('POST', '/fields', t, { name: 'Cost (TZS)', type: 'number' })).data.field;
  const checker = (await call('POST', '/fields', t, { name: 'Checked by', type: 'person' })).data.field;
  assert.equal((await call('POST', '/fields', t, { name: 'Region', type: 'text' })).data.code, 'exists');
  const d = (await call('POST', '/dominoes', t, { title: 'Survey farms' })).data.domino;
  assert.equal((await call('PUT', `/dominoes/${d.id}/fields`, t, { values: { [region.id]: 'Mwanza' } })).data.code, 'bad_value');
  assert.equal((await call('PUT', `/dominoes/${d.id}/fields`, t, { values: { [cost.id]: 'lots' } })).data.code, 'bad_value');
  const ok = await call('PUT', `/dominoes/${d.id}/fields`, t, { values: { [region.id]: 'Arusha', [cost.id]: '250000', [checker.id]: a.user.id } });
  assert.deepEqual(ok.data.fields, { [region.id]: 'Arusha', [cost.id]: 250000, [checker.id]: a.user.id });
  const board = (await call('GET', '/dominoes', t)).data.dominoes.find((x) => x.id === d.id);
  assert.equal(board.fields[region.id], 'Arusha');
  await call('PUT', `/dominoes/${d.id}/fields`, t, { values: { [cost.id]: null } });
  assert.equal((await call('GET', '/dominoes', t)).data.dominoes.find((x) => x.id === d.id).fields[cost.id], undefined);
  assert.equal((await call('GET', '/fields', t)).data.fields.length, 3);
});

test('stages: admins list them; tasks move through them; finishing clears the stage; rules can set one', async () => {
  const a = (await call('POST', '/auth/register', null, { name: 'Sam Stages', email: `ss-${s()}@t.io`, password: 'Tester-pass-2026', orgName: `S ${s()}` })).data;
  const t = a.token;
  const st = await call('PUT', '/stages', t, { stages: ['Design', 'In review', 'QA', 'Done'] });
  assert.deepEqual(st.data.stages, ['Design', 'In review', 'QA'], '"Done" is when it falls');
  const d = (await call('POST', '/dominoes', t, { title: 'Landing page' })).data.domino;
  assert.equal((await call('PUT', `/dominoes/${d.id}/stage`, t, { stage: 'Shipping' })).data.code, 'bad_stage');
  await call('PUT', `/dominoes/${d.id}/stage`, t, { stage: 'In review' });
  assert.equal((await call('GET', '/dominoes', t)).data.dominoes.find((x) => x.id === d.id).stage, 'In review');
  await call('POST', `/dominoes/${d.id}/start`, t);
  await call('POST', `/dominoes/${d.id}/executions`, t, {});
  assert.equal((await call('GET', '/dominoes', t)).data.dominoes.find((x) => x.id === d.id).stage, null);
  // removing a stage clears it from tasks
  const e = (await call('POST', '/dominoes', t, { title: 'Pricing page' })).data.domino;
  await call('PUT', `/dominoes/${e.id}/stage`, t, { stage: 'QA' });
  await call('PUT', '/stages', t, { stages: ['Design'] });
  assert.equal((await call('GET', '/dominoes', t)).data.dominoes.find((x) => x.id === e.id).stage, null);
  // a rule: started → stage Design
  await call('POST', '/automations', t, { name: 'Start in design', trigger: 'started', actions: [{ type: 'set_stage', stage: 'Design' }] });
  await call('POST', `/dominoes/${e.id}/start`, t);
  let stage = null;
  for (let i = 0; i < 60 && stage !== 'Design'; i++) {
    await new Promise((r) => setTimeout(r, 40));
    stage = (await pool.query('SELECT stage FROM dominoes WHERE id = $1', [e.id])).rows[0].stage;
  }
  assert.equal(stage, 'Design');
});
