// Monte Carlo forecasts in plain odds: pace learned without logged minutes, answers in the chat.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrator.js';
import { createApp } from '../src/app.js';
import { calibration, oddsSentence, summarizeRatios } from '../src/engine/forecast.js';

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
const call = async (method, path, token, json) => {
  const r = await fetch(`${origin}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: json ? JSON.stringify(json) : undefined });
  return { status: r.status, data: r.status === 204 ? null : await r.json() };
};
const DAY = 864e5;

test('pace is learned from start and finish times when nobody logs minutes', async () => {
  const reg = await call('POST', '/auth/register', null, { name: 'Pace Person', email: `pace-${Date.now()}@t.io`, password: 'Tester-pass-2026', orgName: 'Pace' });
  const t = reg.data.token;
  const orgId = (await pool.query('SELECT active_org_id FROM users WHERE id = $1', [reg.data.user.id])).rows[0].active_org_id;
  await pool.query('UPDATE users SET capacity_hours_week = 35 WHERE id = $1', [reg.data.user.id]); // 5 working hours a day
  // Four finished 2-hour tasks that each took one full day (5 working hours) one after another: 2.5x the estimate.
  for (let i = 0; i < 4; i++) {
    const d = (await call('POST', '/dominoes', t, { title: `Done ${i}`, effortEstMin: 120 })).data.domino;
    const start = new Date(Date.now() - (10 - i) * DAY);
    await pool.query("UPDATE dominoes SET state = 'fallen', started_at = $2, fell_at = $3 WHERE id = $1", [d.id, start, new Date(start.getTime() + DAY)]);
  }
  // A task clicked done right away says nothing about pace.
  const quick = (await call('POST', '/dominoes', t, { title: 'Instant', effortEstMin: 120 })).data.domino;
  await pool.query("UPDATE dominoes SET state = 'fallen', started_at = now() - interval '2 minutes', fell_at = now() WHERE id = $1", [quick.id]);

  const client = await pool.connect();
  try {
    const c = (await calibration(client, orgId)).get(reg.data.user.id);
    assert.equal(c.calibrated, true);
    assert.equal(c.source, 'pace');
    assert.equal(c.samples, 4);
    assert.ok(c.bias > 2.3 && c.bias < 2.7, `bias ${c.bias}`);
  } finally {
    client.release();
  }
  assert.equal(summarizeRatios([1, 1]).calibrated, false, 'fewer than 3 finished tasks: no calibration');
});

test('odds read as plain words', () => {
  const s = { title: 'Launch', done: false, p50: '2026-10-30T12:00:00Z', p80: '2026-11-03T12:00:00Z', p90: '2026-11-04T12:00:00Z', p95: '2026-11-05T12:00:00Z', dueAt: '2026-10-31T12:00:00Z', onTime: 0.62 };
  assert.equal(oddsSentence(s), '**Launch**: 50% by **Fri 30 Oct**, 80% by **Tue 3 Nov**, 95% by **Thu 5 Nov**. Deadline **Sat 31 Oct**: 62% chance (at risk).');
});

test('the chat answers "when will X finish?", "chances by Friday?" and lists every plan', async () => {
  const reg = await call('POST', '/auth/register', null, { name: 'Odds Asker', email: `odds-${Date.now()}@t.io`, password: 'Tester-pass-2026', orgName: 'Odds' });
  const t = reg.data.token;
  const plan = (await call('POST', '/dominoes', t, { title: 'Website launch', level: 'project', dueAt: new Date(Date.now() + 10 * DAY).toISOString() })).data.domino;
  for (const title of ['Design pages', 'Build pages', 'Test pages']) await call('POST', '/dominoes', t, { title, parentId: plan.id, effortEstMin: 240 });
  const say = async (message) => (await call('POST', '/assistant/chat', t, { message })).data.messages[1];

  const a = await say('when will the website launch finish?');
  assert.match(a.content, /\*\*Website launch\*\*: 50% by \*\*.+\*\*, 80% by .+, 95% by .+\. Deadline .+: \d+% chance/);
  assert.match(a.content, /simulated runs/);
  assert.deepEqual(a.refs, [plan.id]);

  const b = await say('what are the chances it is done by tomorrow?');
  assert.match(b.content, /By \*\*.+\*\*: \d+% chance\./);

  // A follow-up stays on the plan just discussed; a fresh question covers every plan.
  assert.deepEqual((await say('are we on track?')).refs, [plan.id]);
  await call('DELETE', '/assistant', t);
  const c = await say('are we on track?');
  assert.match(c.content, /^Forecasts \(from 1,000 simulated runs\):\n- \*\*Website launch\*\*/);
});
