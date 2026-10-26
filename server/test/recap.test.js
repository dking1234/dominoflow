// Plan templates (built in, saved from a plan, started with dates) and plan docs.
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

const { ruleExtract, findDue } = await import('../src/engine/recap.js');

test('recap: what finished, started, is stuck and late (rule-based without AI)', async () => {
  const a = (await call('POST', '/auth/register', null, { name: 'Rita Recap', email: `rr-${s()}@t.io`, password: 'Tester-pass-2026' })).data;
  const t = a.token;
  const plan = (await call('POST', '/dominoes', t, { title: 'Harvest plan' })).data.domino;
  const done = (await call('POST', '/dominoes', t, { title: 'Book trucks', parentId: plan.id })).data.domino;
  const stuck = (await call('POST', '/dominoes', t, { title: 'Get permits', parentId: plan.id })).data.domino;
  const late = (await call('POST', '/dominoes', t, { title: 'Pay deposit', parentId: plan.id, dueAt: new Date(Date.now() - 864e5).toISOString() })).data.domino;
  assert.equal((await call('POST', `/dominoes/${done.id}/executions`, t, { minutes: 30 })).status < 300, true);
  assert.equal((await call('POST', `/dominoes/${stuck.id}/block`, t, {})).status < 300, true);
  const r = (await call('GET', '/recap?scope=workspace', t)).data;
  assert.equal(r.by, 'rules');
  assert.ok(r.finished.some((x) => x.id === done.id && x.plan === 'Harvest plan'));
  assert.ok(r.blocked.some((x) => x.id === stuck.id));
  assert.ok(r.overdue.some((x) => x.id === late.id));
  assert.match(r.text, /1 finished: "Book trucks"/);
  assert.match(r.text, /Stuck: "Get permits"/);
  assert.match(r.text, /Overdue: "Pay deposit"/);
  const me = (await call('GET', '/recap?scope=me&hours=48', t)).data;
  assert.equal(me.scope, 'me');
  assert.ok(me.finished.length >= 1);
});

test('meeting notes: action items with owners and dates, then tasks under a plan', async () => {
  const people = [{ id: 'a', name: 'Asha Mollel' }, { id: 'b', name: 'John Kim' }];
  const now = new Date('2026-10-26T09:00:00Z'); // a Monday
  const items = ruleExtract(
    `Weekly sync
We talked about the budget and agreed it's fine.
- Asha will send the supplier list by Friday
- John: book the venue (tomorrow)
- [ ] Draft the press release by 2026-11-03
- [x] Old thing already done
Action: call the bank next week @John
Decision: we keep the March launch.`,
    people,
    now,
  );
  assert.deepEqual(
    items.map((i) => [i.title, i.ownerId, i.dueAt]),
    [
      ['Send the supplier list', 'a', '2026-10-30'],
      ['Book the venue', 'b', '2026-10-27'],
      ['Draft the press release', null, '2026-11-03'],
      ['Call the bank', 'b', '2026-11-02'],
    ],
  );
  assert.equal(findDue('due Nov 5', now), '2026-11-05');
  assert.equal(findDue('in 2 weeks', now), '2026-11-09');

  const a = (await call('POST', '/auth/register', null, { name: 'Nora Notes', email: `nn-${s()}@t.io`, password: 'Tester-pass-2026' })).data;
  const t = a.token;
  const ex = (await call('POST', '/notes/actions', t, { text: '- Nora will update the budget by tomorrow\n- check the contract', ai: false })).data;
  assert.equal(ex.by, 'rules');
  assert.equal(ex.items[0].title, 'Update the budget');
  assert.equal(ex.items[0].ownerId, a.user.id);
  assert.equal(ex.items[1].title, 'Check the contract');
  const made = await call('POST', '/notes/tasks', t, { newPlanTitle: 'Sync follow-ups', items: ex.items, notes: 'raw notes here', saveNotes: true });
  assert.equal(made.status, 201);
  assert.equal(made.data.created, 2);
  const all = (await call('GET', '/dominoes', t)).data.dominoes;
  const kids = all.filter((d) => d.parent_id === made.data.parentId);
  assert.deepEqual(kids.map((d) => d.title).sort(), ['Check the contract', 'Update the budget']);
  assert.ok(kids.find((d) => d.title === 'Update the budget').due_at);
  const doc = (await call('GET', `/dominoes/${made.data.parentId}/doc`, t)).data.doc;
  assert.match(doc, /## Meeting notes, \d{4}-\d{2}-\d{2}\n\nraw notes here/);
  assert.equal((await call('POST', '/notes/tasks', t, { items: ex.items })).status, 422);
});
