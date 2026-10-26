// The assistant: built-in answers, proposed actions (never applied by itself), model mode with cleanup, history.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrator.js';
import { createApp } from '../src/app.js';
import { answer, parseDue, snapshot } from '../src/ai/assistant.js';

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
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  return { status: r.status, data: r.status === 204 ? null : await r.json() };
};

async function setup() {
  const reg = await call('POST', '/api/v1/auth/register', null, { name: 'Asha Bot', email: `as-${Date.now()}-${Math.random()}@t.io`, password: 'Tester-pass-2026', orgName: 'A' });
  const t = reg.data.token;
  const mk = async (body) => (await call('POST', '/api/v1/dominoes', t, body)).data.domino;
  const design = await mk({ title: 'Design', level: 'project' });
  const interview = await mk({ title: 'Interview 5 farmers', parentId: design.id, execSteps: ['Farmer A', 'Farmer B', 'Farmer C'] });
  const bank = await mk({ title: 'Call the bank', dueAt: new Date(Date.now() - 864e5).toISOString() });
  return { t, user: reg.data.user, design, interview, bank };
}
const say = async (t, message) => {
  const r = await call('POST', '/api/v1/assistant/chat', t, { message });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.messages[1];
};

test('built-in assistant answers and proposes; nothing changes until confirmed', async () => {
  const { t, design, interview, bank } = await setup();

  const next = await say(t, "What's next?");
  assert.equal(next.mode, 'rules');
  assert.ok(next.refs.includes(bank.id), 'deadline first');
  assert.match(next.content, /Call the bank/);

  const late = await say(t, 'anything overdue?');
  assert.match(late.content, /1 overdue/);
  assert.deepEqual(late.refs, [bank.id]);

  const add = await say(t, 'add task Write report tomorrow in Design');
  assert.equal(add.actions.length, 1);
  assert.equal(add.actions[0].type, 'create');
  assert.equal(add.actions[0].title, 'Write report');
  assert.equal(add.actions[0].parentId, design.id);
  assert.ok(add.actions[0].dueAt);
  assert.match(add.actions[0].label, /inside Design/);

  const keep = await say(t, 'add task Work on report');
  assert.equal(keep.actions[0].title, 'Work on report');

  const done = await say(t, 'done interview');
  assert.equal(done.actions[0].type, 'log');
  assert.equal(done.actions[0].dominoId, interview.id);
  assert.match(done.actions[0].label, /Farmer A/);

  // Proposals don't touch the board.
  const list = (await call('GET', '/api/v1/dominoes', t)).data.dominoes;
  assert.equal(list.length, 3);
  assert.equal(list.find((d) => d.id === interview.id).exec_done, 0);

  // Marking the action done is remembered.
  const p = await call('PATCH', `/api/v1/assistant/messages/${done.id}/actions/0`, t, { status: 'done' });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  const hist = (await call('GET', '/api/v1/assistant', t)).data;
  assert.equal(hist.status.mode, 'rules');
  assert.equal(hist.messages.length, 10);
  assert.equal(hist.messages.find((m) => m.id === done.id).actions[0].status, 'done');
  assert.equal((await call('PATCH', `/api/v1/assistant/messages/${done.id}/actions/2`, t, { status: 'done' })).status, 404);

  assert.equal((await call('POST', '/api/v1/assistant/chat', t, { message: '  ' })).status, 422);
  assert.equal((await call('DELETE', '/api/v1/assistant', t)).status, 204);
  assert.equal((await call('GET', '/api/v1/assistant', t)).data.messages.length, 0);
});

test('model mode: replies are grounded, bad ids and impossible actions are dropped; failures fall back', async () => {
  const { user, bank, design } = await setup();
  const realFetch = globalThis.fetch;
  const env = { ...process.env };
  process.env.AI_PROVIDER = 'anthropic';
  process.env.AI_API_KEY = 'test-key';
  let sent;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://api.anthropic.com')) return realFetch(url, init);
    sent = JSON.parse(init.body);
    const reply = {
      reply: 'Call the bank first, it is overdue.',
      refs: [bank.id, '00000000-0000-0000-0000-000000000000'],
      actions: [
        { type: 'log', dominoId: bank.id },
        { type: 'log', dominoId: design.id }, // a project: no executions of its own
        { type: 'start', dominoId: '00000000-0000-0000-0000-000000000000' },
        { type: 'create', title: 'Follow up', parentId: '00000000-0000-0000-0000-000000000000' },
      ],
    };
    return new Response(JSON.stringify({ content: [{ type: 'text', text: '```json\n' + JSON.stringify(reply) + '\n```' }] }), { status: 200 });
  };
  const client = await pool.connect();
  try {
    const snap = await snapshot(client, { orgId: user.orgId, userId: user.id });
    const out = await answer(snap, [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'Hello!' }], 'what first?');
    assert.equal(out.mode, 'llm');
    assert.deepEqual(out.refs, [bank.id]);
    assert.deepEqual(
      out.actions.map((a) => a.type),
      ['log'], // only the valid log survives in the first three
    );
    assert.equal(sent.messages.length, 3);
    assert.match(sent.system, /Call the bank/);

    globalThis.fetch = async (url, init) =>
      String(url).startsWith('https://api.anthropic.com') ? new Response('{"error":{"message":"overloaded"}}', { status: 529 }) : realFetch(url, init);
    const fb = await answer(snap, [], 'any ideas to speed this week up?');
    assert.equal(fb.mode, 'rules');
    assert.match(fb.note, /overloaded/);
    // Questions about the data are answered from it directly, without the model.
    const direct = await answer(snap, [], "what's overdue?");
    assert.equal(direct.mode, 'rules');
    assert.equal(direct.note, undefined);
    assert.match(direct.reply, /overdue/);
  } finally {
    client.release();
    globalThis.fetch = realFetch;
    process.env = env;
  }
});

test('due dates in plain words', () => {
  const now = new Date('2026-10-21T09:00:00'); // a Wednesday
  const day = (s) => new Date(parseDue(s, now)).toDateString();
  assert.equal(day('tomorrow'), new Date('2026-10-22T12:00:00').toDateString());
  assert.equal(day('by friday'), new Date('2026-10-23T12:00:00').toDateString());
  assert.equal(day('in 10 days'), new Date('2026-10-31T12:00:00').toDateString());
  assert.equal(day('nov 12'), new Date('2026-11-12T12:00:00').toDateString());
  assert.equal(day('2026-12-01'), new Date('2026-12-01T12:00:00').toDateString());
  assert.equal(parseDue('call the bank', now), null);
});

test('OpenAI-compatible providers (OpenRouter, NVIDIA): JSON mode with fallback, thinking removed', async () => {
  const { extractJson, completeJsonChat, aiStatus } = await import('../src/ai/provider.js');
  assert.deepEqual(extractJson('<think>maybe {"x":1}?</think>\n{"reply":"hi"}'), { reply: 'hi' });
  const realFetch = globalThis.fetch;
  const env = { ...process.env };
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body), headers: init.headers });
    if (JSON.parse(init.body).response_format) return new Response('{"error":{"message":"response_format is not supported"}}', { status: 400 });
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"reply":"ok"}' } }] }), { status: 200 });
  };
  try {
    process.env.AI_PROVIDER = 'nvidia';
    process.env.AI_API_KEY = 'nvapi-test';
    delete process.env.AI_MODEL;
    assert.equal(aiStatus().ready, true);
    assert.deepEqual(await completeJsonChat({ system: 's', messages: [{ role: 'user', content: 'u' }] }), { reply: 'ok' });
    assert.equal(calls[0].url, 'https://integrate.api.nvidia.com/v1/chat/completions');
    assert.equal(calls[0].body.model, 'meta/llama-3.3-70b-instruct');
    assert.equal(calls.length, 2, 'retried without JSON mode');
    assert.equal(calls[1].body.response_format, undefined);

    process.env.AI_PROVIDER = 'openrouter';
    process.env.AI_MODEL = 'qwen/qwen3-coder:free';
    calls.length = 0;
    await completeJsonChat({ system: 's', messages: [{ role: 'user', content: 'u' }] });
    assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(calls[0].headers['X-Title'], 'DominoFlow');
    assert.equal(calls[0].body.model, 'qwen/qwen3-coder:free');

    process.env.AI_API_KEY = '';
    assert.equal(aiStatus().ready, false);
  } finally {
    globalThis.fetch = realFetch;
    process.env = env;
  }
});

test('routing, follow-ups and guards against made-up changes', async () => {
  const { intentOf, detectLang, honest, groundActions, followUp } = await import('../src/ai/assistant.js');
  assert.equal(intentOf('Who is working on what?'), 'data');
  assert.equal(intentOf('check my tasks'), 'data');
  assert.equal(intentOf('what is pending'), 'data');
  assert.equal(intentOf('lets create a task'), 'create');
  assert.equal(intentOf('done'), 'confirm');
  assert.equal(intentOf('doen'), 'confirm');
  assert.equal(intentOf('Why was the dashboard delayed?'), 'memory');
  assert.equal(intentOf('what is on project overview in launch project'), 'memory');
  assert.equal(intentOf('plan for me how to execute'), 'other');
  assert.equal(detectLang('Who is working on what?'), 'en');
  assert.equal(detectLang('nataka kuongeza kazi ya kesho'), 'sw');

  assert.match(honest("Great! I've marked Design as done. Next, Build.", false), /^Next, Build\.\n\nNothing has been changed/);
  assert.match(honest('Starting Design now. Ready?', true), /Ready\?\n\nTap \*\*Confirm\*\*/);
  assert.equal(honest('Design is next.', false), 'Design is next.');

  const { t, user, design, interview, bank } = await setup();
  const client = await pool.connect();
  try {
    const snap = await snapshot(client, { orgId: user.orgId, userId: user.id });
    // The model invents a generic title, a parent and a person nobody mentioned: only real requests survive.
    const g = groundActions(snap, [
      { type: 'create', title: 'Create a new task' },
      { type: 'create', title: 'Contact web client about delay notice', parentId: design.id, assigneeId: user.id },
    ], 'add task for tomorrow i have to contact the web client on the delay notice');
    assert.equal(g.length, 1);
    assert.equal(g[0].parentId, undefined);
    assert.equal(g[0].assigneeId, undefined);
    const keep = groundActions(snap, [{ type: 'create', title: 'Sketch roof', parentId: design.id }], 'add sketch roof in desgn');
    assert.equal(keep[0].parentId, design.id, 'one typo still counts as naming it');

    // "yes" after a proposal re-offers it; "done" after talking about a task offers to log it.
    const proposed = { role: 'assistant', content: 'Start it?', meta: { refs: [bank.id], actions: [{ type: 'start', dominoId: bank.id, status: 'proposed' }] } };
    const yes = followUp(snap, [proposed], 'yes');
    assert.deepEqual(yes.actions, [{ type: 'start', dominoId: bank.id }]);
    const talked = { role: 'assistant', content: 'Interview is next', meta: { refs: [interview.id], actions: [] } };
    assert.equal(followUp(snap, [talked], 'done').actions[0].type, 'log');
    assert.match(followUp(snap, [], 'done').reply, /Which task/);
  } finally {
    client.release();
  }

  // Through the API: "lets create a task" asks for a name instead of inventing one.
  const r = await call('POST', '/api/v1/assistant/chat', t, { message: 'lets create a task' });
  assert.match(r.data.messages[1].content, /What should the task be called/);
  const r2 = await call('POST', '/api/v1/assistant/chat', t, { message: 'add task for tomorrow i have to contact the web client on the delay notice' });
  assert.equal(r2.data.messages[1].actions[0].title, 'Contact the web client on the delay notice');
});

test('steps: new tasks can carry named executions, and existing tasks can get them', async () => {
  const { t, interview, bank } = await setup();
  const add = await call('POST', '/api/v1/assistant/chat', t, { message: 'add task Design flyer tomorrow with steps: sketch, review; then print' });
  const a = add.data.messages[1].actions[0];
  assert.equal(a.title, 'Design flyer');
  assert.deepEqual(a.execSteps, ['sketch', 'review', 'print']);
  assert.match(a.label, /3 steps: sketch → review → print/);
  // Confirming does what the web app does: create with the steps.
  const made = await call('POST', '/api/v1/dominoes', t, { title: a.title, dueAt: a.dueAt, execSteps: a.execSteps });
  assert.equal(made.data.domino.exec_required, 3);
  assert.deepEqual(made.data.domino.exec_steps, ['sketch', 'review', 'print']);

  const set = await call('POST', '/api/v1/assistant/chat', t, { message: 'add steps to call the bank: find number, call, write notes' });
  const s = set.data.messages[1].actions[0];
  assert.equal(s.type, 'steps');
  assert.equal(s.dominoId, bank.id);
  assert.deepEqual(s.execSteps, ['find number', 'call', 'write notes']);
  const patched = await call('PATCH', `/api/v1/dominoes/${bank.id}`, t, { execSteps: s.execSteps });
  assert.equal(patched.status, 200, JSON.stringify(patched.data));
  assert.ok(interview.id);
});

test('model steps only for the task the person named; no doubled confirm line', async () => {
  const { honest, groundActions } = await import('../src/ai/assistant.js');
  assert.equal(honest("I've added it. Confirm below to proceed.", true), 'Confirm below to proceed.');
  const { user, bank, design } = await setup();
  const client = await pool.connect();
  try {
    const snap = await snapshot(client, { orgId: user.orgId, userId: user.id });
    const wrong = groundActions(snap, [{ type: 'steps', dominoId: bank.id, execSteps: ['a', 'b'] }], 'break down Contact the web client into steps');
    assert.equal(wrong.length, 0);
    const right = groundActions(snap, [{ type: 'steps', dominoId: bank.id, execSteps: ['a', 'b'] }], 'break down call the bank into steps');
    assert.equal(right.length, 1);
    assert.ok(design.id);
  } finally {
    client.release();
  }
});

test('"break it down" proposes steps for the task just discussed; filler is dropped from new titles', async () => {
  const { cleanTitle, intentOf, breakdown, followUp } = await import('../src/ai/assistant.js');
  assert.equal(cleanTitle('a bout finishing ui and developing the ui on react native as a second version ui update plan for me'), 'finishing ui and developing the ui on react native as a second version ui update');
  assert.equal(cleanTitle('about the budget please'), 'the budget');
  assert.equal(intentOf('break it don'), 'breakdown');
  assert.equal(intentOf('yes break down'), 'breakdown');
  assert.equal(intentOf('steps for it: draft, review'), 'breakdown');
  assert.equal(intentOf('break down call the bank'), 'breakdown');

  const { t, user, bank } = await setup();
  const r = await call('POST', '/api/v1/assistant/chat', t, { message: 'create a task a bout finishing ui and developing the ui on react native plan for me' });
  assert.equal(r.data.messages[1].actions[0].title, 'Finishing ui and developing the ui on react native');

  const client = await pool.connect();
  try {
    const snap = await snapshot(client, { orgId: user.orgId, userId: user.id });
    const talked = [{ role: 'assistant', content: 'Added', meta: { refs: [], actions: [{ type: 'create', status: 'done', resultId: bank.id }] } }];
    const listed = await breakdown(snap, talked, 'break it down: find number, call, write notes');
    assert.deepEqual(listed.actions[0], { type: 'steps', dominoId: bank.id, execSteps: ['find number', 'call', 'write notes'] });
    const ask = await breakdown(snap, talked, 'break it don', { useModel: false });
    assert.match(ask.reply, /Which steps should \*\*Call the bank\*\*/);
    assert.equal(ask.actions.length, 0);
    // A bare "yes" on a task already in progress asks instead of logging it.
    await client.query("UPDATE dominoes SET state = 'tipping' WHERE id = $1", [bank.id]);
    const snap2 = await snapshot(client, { orgId: user.orgId, userId: user.id });
    const y = followUp(snap2, [{ role: 'assistant', content: 'x', meta: { refs: [bank.id], actions: [] } }], 'ndio');
    assert.equal(y.actions.length, 0);
    assert.match(y.reply, /break it down/);
  } finally {
    client.release();
  }

  // With a model: it suggests the steps, as a proposal.
  const realFetch = globalThis.fetch;
  const env = { ...process.env };
  process.env.AI_PROVIDER = 'anthropic';
  process.env.AI_API_KEY = 'k';
  globalThis.fetch = async (url, init) =>
    String(url).startsWith('https://api.anthropic.com')
      ? new Response(JSON.stringify({ content: [{ type: 'text', text: '{"steps":["Find the number","Call the bank","Write notes"]}' }] }), { status: 200 })
      : realFetch(url, init);
  try {
    const m = await call('POST', '/api/v1/assistant/chat', t, { message: 'break down call the bank' });
    const a = m.data.messages[1];
    assert.equal(a.actions[0].type, 'steps');
    assert.deepEqual(a.actions[0].execSteps, ['Find the number', 'Call the bank', 'Write notes']);
    assert.match(a.content, /suggested steps/);
  } finally {
    globalThis.fetch = realFetch;
    process.env = env;
  }
});

test('model task proposals: no parent unless "in X", no date unless one was given', async () => {
  const { groundActions } = await import('../src/ai/assistant.js');
  const { user, design } = await setup();
  const client = await pool.connect();
  try {
    const snap = await snapshot(client, { orgId: user.orgId, userId: user.id });
    const a = { type: 'create', title: 'Design the logo', parentId: design.id, dueAt: new Date(Date.now() + 864e5).toISOString() };
    const plain = groundActions(snap, [{ ...a }], 'create a task to design the logo');
    assert.equal(plain[0].parentId, undefined);
    assert.equal(plain[0].dueAt, undefined);
    const placed = groundActions(snap, [{ ...a }], 'add design the logo in Design tomorrow');
    assert.equal(placed[0].parentId, design.id);
    assert.ok(placed[0].dueAt);
    const looks = groundActions(snap, [{ ...a }], 'create a task to design it in a nice style');
    assert.equal(looks[0].parentId, undefined, '"in" followed by something else is not a place');
  } finally {
    client.release();
  }
});

test('steps done in plain words, quoted titles with dates, and "create … and break it down" in one go', async () => {
  const { stepDone, quotedTitle } = await import('../src/ai/assistant.js');
  assert.deepEqual(quotedTitle('create a task "notifying management on unpaid bills by tomorrow" also lets break it down').title, 'Notifying management on unpaid bills');
  const { t, user, interview, bank } = await setup();
  const client = await pool.connect();
  try {
    const snap = await snapshot(client, { orgId: user.orgId, userId: user.id });
    const talked = [{ role: 'assistant', content: 'x', meta: { refs: [interview.id], actions: [] } }];
    const byName = stepDone(snap, [], 'farmer a done');
    assert.deepEqual(byName.actions, [{ type: 'log', dominoId: interview.id }]);
    assert.match(byName.reply, /Log \*\*Farmer A\*\* on \*\*Interview 5 farmers\*\*/);
    const later = stepDone(snap, [], 'farmer c is complete');
    assert.match(later.reply, /Log \*\*Farmer A\*\*.*\*\*Farmer C\*\* comes after this one/);
    assert.equal(stepDone(snap, talked, 'clear step one').actions[0].dominoId, interview.id);
    // Naming the task and saying it's done (even with a date word in the title) logs it, not a "due" list.
    const titled = stepDone(snap, [], 'on call the bank i have completed it, mark done');
    assert.equal(titled.actions[0].dominoId, bank.id);
    assert.equal(stepDone(snap, [], 'what is done this week?'), null);
  } finally {
    client.release();
  }
  const r = await call('POST', '/api/v1/assistant/chat', t, { message: 'farmer a done' });
  assert.equal(r.data.messages[1].actions[0].type, 'log');

  const realFetch = globalThis.fetch;
  const env = { ...process.env };
  process.env.AI_PROVIDER = 'anthropic';
  process.env.AI_API_KEY = 'k';
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://api.anthropic.com')) return realFetch(url, init);
    const body = JSON.parse(init.body);
    const text = /break one work task/.test(body.system)
      ? '{"steps":["Check hosting bills","Check server bills","Write the summary","Send to management"]}'
      : JSON.stringify({ reply: 'What should it be called?', refs: [], actions: [] }); // the model gave no action: the quoted title still works
    return new Response(JSON.stringify({ content: [{ type: 'text', text }] }), { status: 200 });
  };
  try {
    const m = await call('POST', '/api/v1/assistant/chat', t, { message: 'create a task "notifying management on unpaid bills by tomorrow" also lets break it down because we have hosting and server side' });
    const a = m.data.messages[1].actions[0];
    assert.equal(a.type, 'create');
    assert.equal(a.title, 'Notifying management on unpaid bills');
    assert.ok(a.dueAt);
    assert.deepEqual(a.execSteps, ['Check hosting bills', 'Check server bills', 'Write the summary', 'Send to management']);
    assert.equal(m.data.messages[1].actions.length, 1, 'no steps put on some other task');
  } finally {
    globalThis.fetch = realFetch;
    process.env = env;
  }
});

test('similar tasks: the named task and the task in focus win; logged steps are skipped', async () => {
  const { stepDone } = await import('../src/ai/assistant.js');
  const { t, user } = await setup();
  const mk = async (body) => (await call('POST', '/api/v1/dominoes', t, body)).data.domino;
  const old = await mk({ title: 'Notifying management on unpaid bills by tomorrow', execSteps: ['Collect unpaid bill details', 'Compile summary report', 'Draft message'] });
  await call('POST', `/api/v1/dominoes/${old.id}/executions`, t, {});
  const other = await mk({ title: 'Finishing the UI', execSteps: ['Notify management of unpaid bills', 'Build screens'] });
  const fresh = await mk({ title: 'Notifying management on unpaid bills', execSteps: ['Gather unpaid bill details from hosting provider', 'Prepare summary report on server-side costs', 'Send email'] });
  const client = await pool.connect();
  try {
    const snap = await snapshot(client, { orgId: user.orgId, userId: user.id });
    const focus = [{ role: 'assistant', content: 'x', meta: { refs: [fresh.id], actions: [] } }];
    const a = stepDone(snap, focus, 'gather unpaid bill details done');
    assert.equal(a.actions[0].dominoId, fresh.id);
    // Even when the last reply was about another task, the better-matching step wins.
    const elsewhere = [{ role: 'assistant', content: 'x', meta: { refs: [other.id], actions: [] } }];
    assert.equal(stepDone(snap, elsewhere, 'gather unpaid bill details done').actions[0].dominoId, fresh.id);
    const b = stepDone(snap, focus, 'on notifying management on unpaid bills i have completed the summary report, mark done');
    assert.equal(b.actions[0].dominoId, fresh.id);
    assert.match(b.reply, /Log \*\*Gather unpaid bill details from hosting provider\*\*.*\*\*Prepare summary report on server-side costs\*\* comes after this one/);
    assert.ok(other.id);
  } finally {
    client.release();
  }
});

test('steps the chat can do: listed, done as a draft to review, saved as a comment, then logged', async () => {
  const { aiCanDo, intentOf, canDoReply, doStep } = await import('../src/ai/assistant.js');
  assert.equal(aiCanDo('Draft notification message'), true);
  assert.equal(aiCanDo('Compile summary report'), true);
  assert.equal(aiCanDo('Call the bank'), false);
  assert.equal(aiCanDo('Send email to management'), false);
  assert.equal(aiCanDo('Draft the email to management'), true);
  assert.equal(intentOf('check for an execution that chat can execute'), 'cando');
  assert.equal(intentOf('what can you do for me?'), 'cando');
  assert.equal(intentOf('do it'), 'do');
  assert.equal(intentOf('do the summary report for me'), 'do');

  const { t, user } = await setup();
  const mk = async (body) => (await call('POST', '/api/v1/dominoes', t, body)).data.domino;
  const bills = await mk({ title: 'Notify management on unpaid bills', execSteps: ['Collect unpaid bill details', 'Draft notification message', 'Send to management'] });
  await call('POST', `/api/v1/dominoes/${bills.id}/executions`, t, {});
  const client = await pool.connect();
  let snap;
  try {
    snap = await snapshot(client, { orgId: user.orgId, userId: user.id });
  } finally {
    client.release();
  }
  const list = canDoReply(snap);
  assert.match(list.reply, /Draft notification message\*\* \(step 2 of \*\*Notify management on unpaid bills/);
  assert.doesNotMatch(list.reply, /Call the bank/);

  // Without a model it says so; with one it writes the draft and offers to save it and log the step.
  assert.match((await doStep(snap, [], 'do it')).reply, /needs the AI model/);
  const realFetch = globalThis.fetch;
  const env = { ...process.env };
  process.env.AI_PROVIDER = 'anthropic';
  process.env.AI_API_KEY = 'k';
  let prompt;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://api.anthropic.com')) return realFetch(url, init);
    prompt = JSON.parse(init.body).messages[0].content;
    return new Response(JSON.stringify({ content: [{ type: 'text', text: 'Dear management,\n- Hosting: [amount] unpaid\n- Server: [amount] unpaid' }] }), { status: 200 });
  };
  try {
    const r = await call('POST', '/api/v1/assistant/chat', t, { message: 'draft notification message for me' });
    const a = r.data.messages[1];
    assert.match(prompt, /Step to do now: Draft notification message \(step 2 of 3\)/);
    assert.match(a.content, /Dear management/);
    assert.deepEqual(a.actions.map((x) => x.type), ['note', 'log']);
    assert.match(a.actions[0].label, /Save this draft to “Notify management on unpaid bills” as a comment/);
    const c = await call('POST', `/api/v1/dominoes/${bills.id}/comments`, t, { body: a.actions[0].body });
    assert.equal(c.status, 201, JSON.stringify(c.data));
    // A step it can't do is handed back.
    const call2 = await call('POST', '/api/v1/assistant/chat', t, { message: 'do call the bank for me' });
    assert.match(call2.data.messages[1].content, /needs you/);
  } finally {
    globalThis.fetch = realFetch;
    process.env = env;
  }
});
