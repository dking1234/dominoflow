// Plans: drafted in the chat or the planner, started by hand, edited, changed in words, then created.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrator.js';
import { createApp } from '../src/app.js';
import { planObjective, revisesPlan } from '../src/ai/assistant.js';
import { ruleRevise, blankDraft } from '../src/ai/decomposer.js';

let server;
let origin;
const env = { ...process.env };
before(async () => {
  process.env.AI_PROVIDER = 'none';
  await migrate({ quiet: true });
  server = http.createServer(createApp()).listen(0);
  origin = `http://127.0.0.1:${server.address().port}/api/v1`;
});
after(async () => {
  process.env = env;
  server.close();
  await pool.end();
});
const call = async (method, path, token, json) => {
  const r = await fetch(`${origin}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  return { status: r.status, data: r.status === 204 ? null : await r.json() };
};
async function login() {
  const reg = await call('POST', '/auth/register', null, { name: 'Pia Planner', email: `pp-${Date.now()}-${Math.random()}@t.io`, password: 'Tester-pass-2026', orgName: 'P' });
  return reg.data.token;
}
const say = async (t, message) => (await call('POST', '/assistant/chat', t, { message })).data.messages[1];

test('what counts as a plan request or a change to one', () => {
  assert.equal(planObjective('plan a product launch'), 'Product launch');
  assert.equal(planObjective('Make a plan for the Kilimo dashboard v2'), 'Kilimo dashboard v2');
  assert.equal(planObjective('panga mpango wa mafunzo ya madereva'), 'Mafunzo ya madereva');
  assert.equal(planObjective('plan for me how to execute'), null);
  assert.equal(planObjective("what's next?"), null);
  assert.equal(revisesPlan('add a testing phase'), true);
  assert.equal(revisesPlan('remove marketing'), true);
  assert.equal(revisesPlan('yes'), false);
  assert.equal(revisesPlan("what's overdue?"), false);
});

test('rule edits work without a model', () => {
  let d = blankDraft({ objective: 'Open a shop', context: 'Find a place\nStock' });
  d = ruleRevise(d, 'add Sign the lease under Find a place');
  d = ruleRevise(d, 'steps for sign the lease: read, negotiate, sign');
  d = ruleRevise(d, 'rename Stock to Buy stock');
  d = ruleRevise(d, 'add project Marketing');
  d = ruleRevise(d, 'remove marketing');
  const lease = d.objective.children[0].children[0];
  assert.equal(lease.title, 'Sign the lease');
  assert.deepEqual(lease.execSteps, ['read', 'negotiate', 'sign']);
  assert.equal(lease.execRequired, 3);
  assert.equal(d.objective.children[1].title, 'Buy stock');
  assert.equal(d.objective.children.length, 2);
  assert.equal(ruleRevise(d, 'make it shorter'), null);
});

test('chat: draft a plan, change it in words, edit by hand, create it with steps', async () => {
  const t = await login();
  const a = await say(t, 'plan a product launch');
  const plan = a.actions[0];
  assert.equal(plan.type, 'plan');
  assert.ok(plan.draftId);
  assert.ok(plan.count >= 5);
  assert.match(a.content, /draft plan/);

  // "yes" doesn't create silently; it points at the button.
  assert.match((await say(t, 'yes')).content, /Create \d+ dominoes/);
  const again = await say(t, 'plan a product launch');
  const plan2 = again.actions[0];

  // A change in words updates the same draft and replaces the earlier card.
  const b = await say(t, 'add Write press release under Execute');
  const changed = b.actions[0];
  assert.equal(changed.draftId, plan2.draftId);
  assert.equal(changed.count, plan2.count + 1);
  const hist = (await call('GET', '/assistant', t)).data.messages;
  const old = hist.find((m) => m.actions?.[0]?.draftId === plan2.draftId && m.id !== b.id && m.role === 'assistant');
  assert.equal(old.actions[0].status, 'replaced');

  // Without a model, open-ended changes explain what works.
  const c = await say(t, 'make it shorter please, plan only');
  assert.match(c.content, /add X under Y/);

  // Hand edits in the planner are saved to the same draft.
  const d = (await call('GET', `/ai/drafts/${plan2.draftId}`, t)).data;
  const exec = d.draft.objective.children.find((p) => p.title === 'Execute');
  const pr = exec.children.find((x) => x.title === 'Write press release');
  pr.execSteps = ['Draft', 'Review', 'Send'];
  const put = await call('PUT', `/ai/drafts/${plan2.draftId}`, t, { draft: d.draft });
  assert.equal(put.status, 200);
  assert.equal((await call('GET', `/ai/drafts/${plan2.draftId}`, t)).data.revisions, 1);

  const acc = await call('POST', `/ai/drafts/${plan2.draftId}/accept`, t, {});
  assert.equal(acc.status, 201, JSON.stringify(acc.data));
  const made = (await pool.query("SELECT exec_steps, exec_required FROM dominoes WHERE title = 'Write press release' AND id IN (SELECT descendant FROM domino_closure WHERE ancestor = $1)", [acc.data.rootId])).rows[0];
  assert.deepEqual(made.exec_steps, ['Draft', 'Review', 'Send']);
  assert.equal(made.exec_required, 3);
  assert.equal((await call('POST', `/ai/drafts/${plan2.draftId}/accept`, t, {})).status, 409, 'only once');
});

test('planner: start by hand, then change in words', async () => {
  const t = await login();
  const r = await call('POST', '/ai/drafts', t, { objective: 'Hire a driver', context: '- Advertise\n- Interview' });
  assert.equal(r.status, 201);
  assert.equal(r.data.provider, 'manual');
  assert.deepEqual(r.data.draft.objective.children.map((x) => x.title), ['Advertise', 'Interview']);
  const v = await call('POST', `/ai/drafts/${r.data.draftId}/revise`, t, { instruction: 'add Check licences under Interview' });
  assert.equal(v.status, 200);
  assert.equal(v.data.by, 'rules');
  assert.equal(v.data.draft.objective.children[1].children[0].title, 'Check licences');
  const bad = await call('POST', `/ai/drafts/${r.data.draftId}/revise`, t, { instruction: 'make it better' });
  assert.equal(bad.status, 422);
});

test('with a model: open-ended changes go to it with the current plan, and the answer is repaired', async () => {
  const t = await login();
  const r = await call('POST', '/ai/drafts', t, { objective: 'Launch app', context: 'Build\nRelease' });
  const realFetch = globalThis.fetch;
  process.env.AI_PROVIDER = 'anthropic';
  process.env.AI_API_KEY = 'k';
  let sent;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://api.anthropic.com')) return realFetch(url, init);
    sent = JSON.parse(init.body);
    const plan = { objective: { title: 'Launch app', children: [{ title: 'Build' }, { title: 'Test', children: [{ title: 'Run QA', execSteps: ['Smoke', 'Regression'] }] }, { title: 'Release' }] }, edges: [{ from: 'Build', to: 'Test' }] };
    return new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(plan) }] }), { status: 200 });
  };
  try {
    const v = await call('POST', `/ai/drafts/${r.data.draftId}/revise`, t, { instruction: 'add a testing phase between build and release' });
    assert.equal(v.status, 200, JSON.stringify(v.data));
    assert.equal(v.data.by, 'model');
    assert.match(sent.messages[0].content, /Current plan:/);
    assert.match(sent.messages[0].content, /add a testing phase/);
    const qa = v.data.draft.objective.children[1].children[0];
    assert.deepEqual(qa.execSteps, ['Smoke', 'Regression']);
    assert.equal(qa.execRequired, 2);
    assert.equal(v.data.draft.edges.length, 1);
  } finally {
    globalThis.fetch = realFetch;
    process.env.AI_PROVIDER = 'none';
  }
});
